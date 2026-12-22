import { expect, test } from "bun:test";
import { dshModelNamesSection } from "../tools/harnesses/dsh.mjs";
import { roleSkills } from "../tools/harnesses/shared.mjs";
import { loadModels } from "../tools/models.mjs";
import { RUNTIMES } from "../tools/runtimes.mjs";

const runtime = RUNTIMES.find((row) => row.name === "DeepSeek Harness");

test("DSH Model names are generated from configured roles and panels", () => {
  const models = loadModels();
  expect(runtime.modelNames).toBe(dshModelNamesSection);
  const text = runtime.modelNames(models);
  for (const skill of roleSkills(models)) expect(text).toContain(`\`${skill}\``);

  const fixture = runtime.modelNames({
    roles: [
      { skill: "dsh-fixture-worker", tier: "worker" },
      { skill: "dsh-fixture-panel", tier: "panel" },
      { skill: "dsh-fixture-panel", tier: "panel" },
    ],
  });
  expect(fixture).toContain("`dsh-fixture-worker`");
  expect(fixture).toContain("Diverse-model panels (`dsh-fixture-panel`)");
  expect(fixture).not.toContain("`arena`");
  expect(fixture).not.toContain("`architect`");
});
