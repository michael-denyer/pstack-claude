import { expect, test } from "bun:test";
import { validateKimiManifest } from "../tools/harnesses/kimi.mjs";

test("Kimi manifest requires its packaged skills and prompt", () => {
  const manifest = { name: "pstack", skills: "./plugins/pstack/skills", systemPromptPath: "./plugins/pstack/hooks/kimi-instructions.md" };
  expect(() => validateKimiManifest(manifest, { pathExists: () => true })).not.toThrow();
  expect(() => validateKimiManifest({ ...manifest, skills: "./missing" }, { pathExists: () => true })).toThrow();
  expect(() => validateKimiManifest(manifest, { pathExists: () => false })).toThrow();
});
