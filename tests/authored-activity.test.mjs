import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../plugins/pstack/skills/what-did-i-get-done/scripts/activity.mjs", import.meta.url));

test("filters by local author day, exact email and parent count, and retains revert information", () => {
  const repo = mkdtempSync(join(tmpdir(), "activity-"));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], {encoding:"utf8"}).trim();
  const read = (...args) => JSON.parse(execFileSync("node", [script, ...args], {cwd:repo,encoding:"utf8"}));
  try {
    git("init","--initial-branch=main");
    git("config","user.email","a+b@example.invalid");
    git("config","user.name","Demo");
    git("config","commit.gpgsign","false");
    const tree=git("write-tree");
    function commit(subject, date, parents=[], email="a+b@example.invalid", body="") {
      return execFileSync("git",["-C",repo,"commit-tree",tree,...parents.flatMap(id=>["-p",id]),"-m",subject,"-m",body],
        {encoding:"utf8",env:{...process.env,GIT_AUTHOR_EMAIL:email,GIT_AUTHOR_DATE:date,GIT_COMMITTER_DATE:"2026-12-01T00:00:00Z"}}).trim();
    }
    const before=commit("too early","2026-10-24T22:59:59Z");
    const first=commit("eligible start","2026-10-24T23:00:00Z",[before]);
    const other=commit("other author","2026-10-25T02:00:00Z",[first],"aab@example.invalid");
    const last=commit("undo", "2026-10-25T23:59:59Z",[first],undefined,`This reverts commit ${first}.`);
    const merge=commit("merge","2026-10-25T23:59:59Z",[other,last]);
    const after=commit("too late","2026-10-26T00:00:00Z",[merge]);
    git("update-ref","HEAD",after);
    const result=read("2026-10-25","2026-10-25","Europe/London");
    expect(result.zone).toBe("Europe/London");
    expect(result.commits.map(c=>c.subject).sort()).toEqual(["eligible start","undo"]);
    expect(result.commits.find(c=>c.subject==="undo").reverts).toBe(first);
    expect(read("2026-11-01","2026-11-01","Europe/London").commits).toEqual([]);
    expect(() => read("2026-02-30","2026-03-01","UTC")).toThrow();
  } finally { rmSync(repo,{recursive:true,force:true}); }
});
