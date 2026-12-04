// The live suite's model prediction, against a stand-in for Pi's catalog commands.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

import { fixtureModels } from "./harness.mjs";
import { agentModels } from "./live-harness.mjs";

// Pi 1.5.1's catalog as the live suite meets it: --list-models prints the
// models stored in the agent dir, and pi.dev's newer models are stored only
// once a refresh has fetched them, as `update --models` or an RPC session's
// background refresh does.
const FAKE_PI = `#!/bin/sh
dir=$PI_CODING_AGENT_DIR
case "$*" in
  "update --models")
    if [ -f "$dir/offline" ]; then echo "pi.dev unreachable" >&2; exit 1; fi
    cp "$dir/pi.dev" "$dir/store" && echo "Model catalogs refreshed" ;;
  --list-models)
    echo "provider  model"
    cat "$dir/bundled"
    if [ -f "$dir/store" ]; then cat "$dir/store"; fi ;;
  *) echo "unexpected: pi $*" >&2; exit 2 ;;
esac
`;

const TIERS = { default: "opus", strongest: "fable", worker: "sonnet" };
const CODEX = { default: "tier-default", strongest: "tier-strongest", worker: "tier-worker" };
const TABLE = { opus: "table-opus", fable: "table-fable", sonnet: "table-sonnet", haiku: "table-haiku" };
const PARENT = `openai/${TABLE.sonnet}`;
const ALIASES = ["opus", "fable", "sonnet"];

let roots = [];
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots = [];
});

function catalogWorld() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "pstack-live-harness-")));
  roots.push(root);
  const bin = join(root, "bin");
  const agentDir = join(root, "agent");
  mkdirSync(bin);
  mkdirSync(agentDir);
  writeFileSync(join(bin, "pi"), FAKE_PI);
  chmodSync(join(bin, "pi"), 0o755);
  const openai = Object.fromEntries(Object.entries(TABLE).map(([alias, id]) => [alias, `openai/${id}`]));
  const models = { ...fixtureModels, tiers: TIERS, codex: CODEX, pi: { ...fixtureModels.pi, models: { ...fixtureModels.pi.models, openai } } };
  writeFileSync(join(root, "models.json"), JSON.stringify(models));
  const rows = (ids) => ids.map((id) => `openai    ${id}\n`).join("");
  writeFileSync(join(agentDir, "bundled"), rows(Object.values(TABLE)));
  writeFileSync(join(agentDir, "pi.dev"), rows(Object.values(CODEX)));
  const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}`, PI_CODING_AGENT_DIR: agentDir };
  return { root, agentDir, env };
}

test("the prediction reads pi.dev's catalog, which an RPC session fetches before the agent calls", () => {
  const { root, env } = catalogWorld();
  const predicted = agentModels(root, "", PARENT, env, ALIASES);
  expect(Object.fromEntries(predicted)).toEqual({
    opus: `openai/${CODEX.default}`,
    fable: `openai/${CODEX.strongest}`,
    sonnet: `openai/${CODEX.worker}`,
  });
});

test("a failed catalog refresh fails the prediction rather than predicting from a stale catalog", () => {
  const { root, agentDir, env } = catalogWorld();
  writeFileSync(join(agentDir, "offline"), "");
  expect(() => agentModels(root, "", PARENT, env, ALIASES)).toThrow(/pi update --models failed: pi\.dev unreachable/);
});
