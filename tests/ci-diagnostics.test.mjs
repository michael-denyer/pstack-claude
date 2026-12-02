import { expect, test } from "bun:test";
import {diagnostics, excerpt} from "../plugins/pstack/skills/fix-ci/scripts/diagnostics.mjs";

const pr = "https://github.example/demo/store/pull/8";
const check = (name, link) => ({name, link, bucket:"fail", state:"FAILURE"});
const job = (id) => check("test " + id, pr.replace("/pull/8", "/actions/runs/" + id + "/job/" + id));
function provider(checks, moved = false) {
  let views = 0;
  return (args) => {
    if (args[0] === "pr" && args[1] === "view") return JSON.stringify({url:pr,headRefOid: views++ && moved ? "new" : "head"});
    if (args[1] === "checks") return JSON.stringify(checks);
    expect(args).toContain("github.example/demo/store");
    if (args.includes("--json")) return JSON.stringify({headSha:args[2] === "1" ? "old" : "head",jobs:[{databaseId:2,name:"test 2"}]});
    expect(args).toContain("2");
    return "setup\n##[group]Run invoices\nnoise\nnoise\nFAIL invoice_total\nexpected 12, got 9\n";
  };
}
test("keeps actionable text, original line numbers and its command", () => {
  const checks = [job(1), check("Build service","https://build.example/8"), job(2)];
  const result = diagnostics({}, provider(checks));
  expect(result.failures).toEqual(checks);
  expect(result.gaps[0]).toContain("old");
  expect(result.diagnostic.lines).toContain("6 expected 12, got 9");
  expect(result.diagnostic.lines).toContain("2 ##[group]Run invoices");
  expect(result.diagnostic.lines).not.toContain("1 setup");
});
test("returns full failed-step output when markers are absent or expansion is requested", () => {
  expect(excerpt("starting\n9 differs from 12\n##[error]Process completed with exit code 1.").lines).toHaveLength(3);
  expect(excerpt("setup\nFAIL xyz\nend", true).mode).toBe("full failed-step log");
  expect(() => excerpt("")).toThrow("empty");
});
test("a head move invalidates the diagnostic, and empty inventory cannot select a job", () => {
  const result = diagnostics({}, provider([job(2)],true));
  expect(result.diagnostic).toBeUndefined();
  expect(result.gaps.join()).toContain("head changed");
  expect(() => diagnostics({name:"missing"},provider([]))).toThrow();
});
