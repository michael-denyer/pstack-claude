import {expect, test} from "bun:test";
import {execFileSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync, mkdirSync, symlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const script = fileURLToPath(new URL("../plugins/pstack/skills/blast-radius/scripts/impact.py",import.meta.url));

test("indexes both revisions, deleted definitions and dynamic consumers without following symlinks", () => {
  const dir = mkdtempSync(join(tmpdir(),"blast-impact-"));
  const run = (cmd,...args) => execFileSync(cmd,args,{cwd:dir,encoding:"utf8"}).trim();
  const git = (...args) => run("git","-c","user.name=Test","-c","user.email=test@example.invalid","-c","commit.gpgsign=false",...args);
  try {
    git("init","--initial-branch=main");
    const file=(name,body)=>writeFileSync(join(dir,name),body);
    file("rates.py","def postage():\n    return 2\n\ndef legacy_quote():\n    return 5\n");
    file("catalog.json",'{"module":"rates","method":"postage"}\n');
    file("app.py",'import importlib,json\nfrom pathlib import Path\ncfg=json.loads(Path("catalog.json").read_text())\nprint(getattr(importlib.import_module(cfg["module"]),cfg["method"])())\n');
    file("client.js",'request("legacy_quote");\n');
    file("rates.md","Available legacy export options.\n");
    file("guide.md","Call legacy_quote for a quote.\n");
    file("test_rates.py","from rates import postage\n");
    symlinkSync("rates.py",join(dir,"linked.py"));
    mkdirSync(join(dir,"fixtures"));file("fixtures/invoice.py","postage()\n");
    git("add",".");git("commit","-m","base");
    expect(run("python3","-B","app.py")).toBe("2");
    file("rates.py","def postage():\n    return 5\n");
    git("commit","-am","update rates");
    expect(run("python3","-B","app.py")).toBe("5");
    const out=JSON.parse(run("python3",script,"HEAD^","HEAD"));
    expect(out.changes[0].base).toContainEqual([4,"legacy_quote"]);
    expect(out.changes[0].head).toContainEqual([1,"postage"]);
    expect(Object.keys(out.head_references).sort()).toEqual(["app.py","catalog.json","client.js","guide.md","rates.md","test_rates.py"]);
    expect(out.head_references["app.py"][0].slice(0,2)).toEqual([3,"catalog.json"]);
    expect(out.omissions["excluded name"]).toBe(1);
    expect(out.omissions["non-regular file"]).toBe(1);
    expect(git("show",out.base+":rates.py")).toContain("def legacy_quote");
    expect(git("show",out.head+":rates.py")).not.toContain("def legacy_quote");
  } finally {rmSync(dir,{recursive:true,force:true});}
});
