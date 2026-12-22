// The bug report form offers every runtime the port supports, so a reporter never has to pick a wrong one.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { applyRegions } from "../tools/generate.mjs";
import { loadModels } from "../tools/models.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";

const file = ".github/ISSUE_TEMPLATE/bug_report.yml";
const form = Bun.YAML.parse(readFileSync(new URL(`../${file}`, import.meta.url), "utf8"));
const options = form.body.find((field) => field.id === "runtime").attributes.options;

test("the runtime dropdown lists Claude Code and every runtime in RUNTIMES, in that order", () => {
  const supported = ["Claude Code", ...RUNTIMES.map((runtime) => runtime.name)];
  expect(options.slice(0, supported.length)).toEqual(supported);
});

test("the runtime dropdown ends with the two choices that name no single supported runtime", () => {
  expect(options.slice(RUNTIMES.length + 1)).toEqual([
    "Another harness",
    "More than one, or not specific to a runtime",
  ]);
});

test("regenerating inline runtime options leaves the next dropdown intact", () => {
  const input = [
    "body:",
    "  - type: dropdown",
    "    id: runtime",
    "    attributes:",
    "      options: [Old runtime]",
    "  - type: dropdown",
    "    id: os",
    "    attributes:",
    "      options:",
    "        - Windows",
    "        - Linux",
  ].join("\n");
  const updated = Bun.YAML.parse(applyRegions(file, input, loadModels()));
  expect(updated.body[0].attributes.options).toEqual(options);
  expect(updated.body[1].attributes.options).toEqual(["Windows", "Linux"]);
});
