"""Build a bounded reading list from committed Git objects at two revisions."""

import argparse
import ast
import collections
import difflib
import fnmatch
import json
import re
import subprocess
from pathlib import PurePosixPath

ENV = (".env*", "*.env", "*.env.*")
SKIP = (".netrc", "*.pem", "*.key", "id_rsa*", "*.tfstate*", "*.lock",
        "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "go.sum")
CONFIG = {".json", ".toml", ".yaml", ".yml", ".ini"}
DECLARATION = re.compile(r"\b(?:function|class|interface|const|func|fn)\s+([A-Za-z_]\w*)")


def git(*args):
    return subprocess.check_output(["git", *args])


def inventory(rev):
    entries = {}
    for row in git("ls-tree", "--full-tree", "-rlz", rev).split(b"\0"):
        if row:
            raw, path = row.split(b"\t", 1)
            mode, _, oid, size = raw.split()
            entries[path.decode("utf-8", "surrogateescape")] = (mode, oid, int(size) if size != b"-" else 0)
    return entries


def excluded(path, entry):
    parts = path.lower().split("/")
    if any(fnmatch.fnmatchcase(part, pat) for part in parts for pat in ENV):
        return "excluded name"
    if "fixtures" in parts[:-1] or any(fnmatch.fnmatchcase(parts[-1], pat) for pat in SKIP):
        return "excluded name"
    mode, _, size = entry
    if mode not in (b"100644", b"100755"):
        return "non-regular file"
    if size > 200_000:
        return "over 200000 bytes"
    return None


def read_blob(batch, entry):
    batch.stdin.write(entry[1] + b"\n")
    batch.stdin.flush()
    header = batch.stdout.readline().split()
    if len(header) != 3 or header[1] != b"blob":
        raise ValueError("Expected a Git blob")
    raw = batch.stdout.read(int(header[2]))
    if batch.stdout.read(1) != b"\n":
        raise ValueError("Incomplete Git blob")
    if b"\0" in raw:
        return None
    try:
        return raw.decode("utf-8")
    except UnicodeDecodeError:
        return None


def definitions(path, lines):
    if path.endswith(".py"):
        try:
            tree = ast.parse("\n".join(lines))
            return [(n.name, n.lineno, n.end_lineno) for n in ast.walk(tree)
                    if isinstance(n, (ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef))]
        except (SyntaxError, ValueError, RecursionError):
            pass
    return [(match[1], i, i) for i, line in enumerate(lines, 1) for match in DECLARATION.finditer(line)]


def inspect(base, head, batch):
    trees = [inventory(base), inventory(head)]
    changes = []
    symbols = set()
    paths = sorted(trees[0].keys() | trees[1].keys())
    for path in paths:
        entries = [tree.get(path) for tree in trees]
        if entries[0] == entries[1]:
            continue
        item = {"path": path}
        changes.append(item)
        sides = []
        for entry, side in zip(entries, ("base", "head")):
            lines = []
            if entry:
                reason = excluded(path, entry)
                source = None if reason else read_blob(batch, entry)
                if source is None:
                    item[side] = reason or "binary"
                else:
                    lines = source.splitlines()
                    item[side] = []
            sides.append(lines)
        if not any(isinstance(item.get(side), list) for side in ("base", "head")):
            continue
        symbols.add(PurePosixPath(path).name)
        hunks = difflib.SequenceMatcher(None, *sides).get_opcodes()
        definitions_by_side = [definitions(path, lines) for lines in sides]
        signatures = []
        for lines, decls in zip(sides, definitions_by_side):
            groups = collections.defaultdict(list)
            for name, start, end in decls:
                groups[name].append(lines[start-1:end])
            signatures.append(groups)
        for i, side in enumerate(("base", "head")):
            if not isinstance(item.get(side), list):
                continue
            spans = [(h[1 + 2*i]+1, h[2 + 2*i]) for h in hunks if h[0] != "equal"]
            for name, start, end in definitions_by_side[i]:
                if (signatures[i][name] != signatures[1-i].get(name) or
                        any(start <= last and end >= first and first <= last for first, last in spans)):
                    item[side].append([start, name])
                    symbols.add(name)
            ranges = [[first, last] for first, last in spans if first <= last][:8]
            item[side + "_lines"] = ranges
            preview = []
            for first, last in ranges:
                for line in range(first, min(last+1, first+2)):
                    preview.append([line, sides[i][line-1].strip()[:180]])
            if preview:
                item[side + "_preview"] = preview
    changed_paths = {c["path"] for c in changes}
    changed_stems = {PurePosixPath(path).stem for path in changed_paths}
    prose_terms = {name.replace("_", " ") for name in symbols if "_" in name}
    prose_pattern = re.compile("|".join(map(re.escape, sorted(prose_terms))), re.I) if prose_terms else None
    links = {}
    omitted = collections.Counter()
    overflow = set()

    def scan(terms, configs_only=False):
        if not terms:
            return set()
        regex = re.compile(r"(?<!\w)(?:" + "|".join(map(re.escape, sorted(terms, key=lambda s: (-len(s), s)))) + r")(?!\w)")
        configs = set()
        for path, entry in trees[1].items():
            if path in changed_paths:
                continue
            reason = excluded(path, entry)
            source = None if reason else read_blob(batch, entry)
            if source is None:
                if not configs_only:
                    omitted[reason or "binary"] += 1
                continue
            doc = PurePosixPath(path)
            prose = doc.suffix.lower() in {".md", ".rst", ".txt"}
            sibling = prose and doc.stem in changed_stems and not configs_only
            for i, line in enumerate(source.splitlines(), 1):
                match = regex.search(line)
                if not match and prose and prose_pattern and not configs_only:
                    match = prose_pattern.search(line)
                if match or (sibling and line.strip()):
                    if len(links) < 60 or path in links:
                        hits = links.setdefault(path, [])
                        hit = [i, match[0] if match else "same-stem document", line.strip()[:180]]
                        if len(hits) < 3 and hit not in hits:
                            hits.append(hit)
                    else:
                        overflow.add(path)
                        break
                    if PurePosixPath(path).suffix.lower() in CONFIG:
                        configs.add(PurePosixPath(path).name)
                    if len(links[path]) >= 3:
                        break
        return configs
    configs = scan(symbols)
    scan(configs - symbols, configs_only=True)
    if overflow:
        omitted["additional matching paths"] = len(overflow)
    return dict(base=base, head=head, changes=changes, head_references=links,
                other_head_paths=len(trees[1].keys()-changed_paths-links.keys()),
                omissions=dict(omitted))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base")
    parser.add_argument("head", nargs="?", default="HEAD")
    args = parser.parse_args()
    refs = [git("rev-parse", "--verify", "--end-of-options", r+"^{commit}").decode().strip()
            for r in (args.base, args.head)]
    with subprocess.Popen(["git", "cat-file", "--batch"], stdin=subprocess.PIPE, stdout=subprocess.PIPE) as batch:
        try:
            print(json.dumps(inspect(*refs, batch), separators=(",", ":")))
        finally:
            batch.stdin.close()


if __name__ == "__main__":
    main()
