// CLI regressions against installed Pi, with no model calls or credentials.
import { describe, expect, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

import { AgentRunner } from "../../plugins/pstack/pi/agents.ts";
import { findPiPackage } from "../../tools/pi-package.mjs";
import { useWorld } from "./harness.mjs";
import { PiRpc, textOf } from "./live-harness.mjs";

const piDir = findPiPackage();
const noNode = spawnSync("node", ["--version"]).status !== 0;
const setup = useWorld();
if (process.env.PSTACK_PI_REQUIRE_RUNTIME === "1" && (!piDir || noNode)) throw new Error("The Pi runtime tests require an installed Pi package and node.");

describe.skipIf(!piDir || noNode)("installed Pi child startup", () => {
  for (const [isolation, installed] of [[undefined, false], ["worktree", false], ["worktree", true]]) {
    test(`loads pstack once, isolation=${isolation}, globally installed=${installed}`, async () => {
      const { w, pi, ctx } = setup({ ctx: { model: null } });
      if (installed) writeFileSync(join(w.agentDir, "settings.json"), JSON.stringify({ packages: [join(import.meta.dir, "../..")] }));
      execFileSync("git", ["init", "-b", "main", w.cwd], { stdio: "ignore" });
      execFileSync("git", ["-C", w.cwd, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-m", "base"], { stdio: "ignore" });
      // Isolate Pi's configuration without modifying the test runner's environment.
      const config = join(w.agentDir, "environment.mjs");
      writeFileSync(config, `process.env.PI_CODING_AGENT_DIR = ${JSON.stringify(w.agentDir)};`);
      const runner = new AgentRunner(pi.api, {
        ...w.settings,
        pi: { command: "node", args: ["--import", config, join(piDir, "dist/cli.js")] },
      });
      try {
        // /loop without arguments only prints usage. A handled command proves
        // pstack loaded, without starting a model run in the child.
        const started = await runner.start({ description: "startup probe", prompt: "/loop", isolation }, ctx);
        const result = await runner.wait(started.agent.id);
        expect(result.finalText).toContain("consumed the prompt as an extension command");
        expect(result.exitCode).toBe(0);
      } finally {
        await runner.stopAll();
      }
    }, 15000);
  }
});

// Pi runs the input hooks and checks the sign-in, then marks the session busy,
// then runs automatic compaction and the before_agent_start hooks, and only then
// emits agent_start. /compact also marks it busy, with no run behind it. Only Pi
// can show that order.
describe.skipIf(!piDir || noNode)("/loop typed into an installed Pi with no run started yet", () => {
  async function withPi(fn) {
    const { w } = setup();
    // Keep no recent tokens, so a one-turn session is big enough to compact.
    writeFileSync(join(w.agentDir, "settings.json"), JSON.stringify({ packages: [join(import.meta.dir, "../..")], compaction: { keepRecentTokens: 0 } }));
    const session = new PiRpc({
      cwd: w.cwd,
      env: { ...process.env, PI_CODING_AGENT_DIR: w.agentDir, PI_OFFLINE: "1" },
      model: "faux/faux-1",
      pi: ["node", join(piDir, "dist/cli.js")],
      args: ["-e", join(import.meta.dir, "gated-extension.mjs"), "--no-session"],
    });
    const type = (message) => session.command("prompt", { message, streamingBehavior: "steer" });
    try {
      await fn({
        session,
        type,
        held: (hook) => session.until(() => session.events.some((e) => e.method === "notify" && e.message === `held: ${hook}`), 10_000, `Pi to reach ${hook}`),
        wakeups: () => session.toolResults("schedule_wakeup").map((m) => m.details),
        userTexts: () => session.messages().filter((m) => m.role === "user").map((m) => textOf(m).split("\n")[0]),
      });
    } finally {
      await session.close();
    }
  }
  const refused = { refused: true };
  const scheduled = expect.objectContaining({ delaySeconds: 60 });

  for (const [when, hook] of [["Pi prepares a prompt", "input"], ["a run is starting", "before_agent_start"]]) {
    test(`/loop <prompt> while ${when} starts once that run settles, and its own run re-arms`, async () => {
      await withPi(async ({ session, type, held, wakeups, userTexts }) => {
        await type(`/hold ${hook}`);
        await type("/loop old");
        await held(hook);
        await type("/loop new");
        // The new loop's start is due at once, and has to wait.
        await sleep(200);
        await type(`/release ${hook}`);
        await session.until(() => wakeups().length === 2, 10_000, "the new loop's first run");
        expect(userTexts()).toEqual(["old", "new"]);
        expect(wakeups()).toEqual([refused, scheduled]);
      });
    }, 30000);

    test(`/loop stop while ${when} ends the loop, and the next run can schedule a wakeup`, async () => {
      await withPi(async ({ session, type, held, wakeups }) => {
        await type(`/hold ${hook}`);
        await type("/loop old");
        await held(hook);
        await type("/loop stop");
        await type(`/release ${hook}`);
        await session.idle(0, 10_000);
        expect(wakeups()).toEqual([refused]);
        await session.run("next", 10_000);
        expect(wakeups()).toEqual([refused, scheduled]);
      });
    }, 30000);
  }

  test("/loop stop while Pi prepares a prompt that an input hook then keeps does not refuse the next run's wakeup", async () => {
    await withPi(async ({ session, type, held, wakeups }) => {
      await type("/hold input");
      const kept = type("kept");
      await held("input");
      await type("/loop stop");
      await type("/release input drop");
      await kept;
      // /loop looks every 50 ms whether Pi is done with the prompt.
      await sleep(500);
      await session.run("next", 10_000);
      expect(wakeups()).toEqual([scheduled]);
    });
  }, 30000);

  test("/loop stop during a run also applies to a prompt Pi is still preparing when that run settles", async () => {
    await withPi(async ({ session, type, held, wakeups }) => {
      await type("/hold before_agent_start");
      await type("/loop old");
      await held("before_agent_start");
      await type("/hold input");
      const second = type("second");
      await held("input");
      await type("/loop stop");
      await type("/release before_agent_start");
      await session.idle(0, 10_000);
      await type("/release input");
      await second;
      await session.until(() => wakeups().length === 2, 10_000, "the second prompt's run");
      await session.run("next", 10_000);
      expect(wakeups()).toEqual([refused, refused, scheduled]);
    });
  }, 30000);

  test("/loop stop during /compact applies to a prompt Pi is still preparing", async () => {
    await withPi(async ({ session, type, held, wakeups }) => {
      await session.run("first", 10_000);
      await type("/hold input");
      const second = type("second");
      await held("input");
      await type("/hold session_before_compact");
      const compacted = session.command("compact");
      await held("session_before_compact");
      await type("/loop stop");
      await type("/release session_before_compact");
      await compacted;
      await type("/release input");
      await second;
      await session.until(() => wakeups().length === 2, 10_000, "the second prompt's run");
      await session.run("next", 10_000);
      expect(wakeups()).toEqual([scheduled, refused, scheduled]);
    });
  }, 30000);

  test("/loop stop during /compact does not refuse the next run's wakeup", async () => {
    await withPi(async ({ session, type, held, wakeups }) => {
      await session.run("first", 10_000);
      await type("/hold session_before_compact");
      const compacted = session.command("compact");
      await held("session_before_compact");
      await type("/loop stop");
      await type("/release session_before_compact");
      await compacted;
      await session.run("next", 10_000);
      expect(wakeups()).toEqual([scheduled, scheduled]);
    });
  }, 30000);
});
