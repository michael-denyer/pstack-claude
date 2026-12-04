// omo, a Pi fork, warns when an extension leaves a timer armed after its
// session_shutdown handlers return. See timer-recorder.mjs for how one counts.
import { afterEach, describe, expect, test } from "bun:test";

import { registerOneShot } from "../../plugins/pstack/pi/one-shot.ts";
import { alive, fakeCtx, fakePi, restore, useWorld, waitFor } from "./harness.mjs";
import { expectNoneLeft, recordTimers, stopRecording, timersLeft } from "./timer-recorder.mjs";

const setup = useWorld();
afterEach(stopRecording);

describe("session_shutdown leaves no timer armed", () => {
  test("after a foreground agent that exited on its own", async () => {
    const { pi, ctx } = setup();
    recordTimers();
    await pi.call("agent", { description: "done", prompt: "x" }, ctx);
    await pi.emit("session_shutdown", { reason: "quit" }, ctx);
    expectNoneLeft();
  });

  test("after an agent it stopped has exited", async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ sleep: 30000 }] } });
    recordTimers();
    await pi.call("agent", { description: "running", prompt: "x", run_in_background: true }, ctx);
    await w.until("invocation");
    await pi.emit("session_shutdown", { reason: "quit" }, ctx);
    expectNoneLeft();
  });

  test("after a print run's settle", async () => {
    const { pi, ctx } = setup({ ctx: { mode: "print" } });
    recordTimers();
    await pi.emit("agent_before_settle", { entries: [], continue: false, outcome: "completed" }, ctx);
    await pi.emit("session_shutdown", { reason: "quit" }, ctx);
    expectNoneLeft();
  });

  test("after a print run's settle whose wait for an agent failed", async () => {
    const pi = fakePi();
    registerOneShot(pi.api, { depth: 0 }, { nextExit: () => Promise.reject(new Error("no exit")) });
    recordTimers();
    const settle = pi.emit("agent_before_settle", { entries: [], continue: false, outcome: "completed" }, fakeCtx({ mode: "print" }));
    await expect(settle).rejects.toThrow("no exit");
    expectNoneLeft();
  });

  test("once a restored orphan it reaped has exited on SIGTERM, well inside the kill grace", async () => {
    const { w, pi, ctx } = setup({ script: { default: [{ sleep: 30000 }] } });
    await pi.call("agent", { description: "orphan", prompt: "x", run_in_background: true }, ctx);
    await w.until("invocation");
    // restore() installs the next instance with the world's settings.
    w.settings.killGraceMs = 5000;
    recordTimers();
    await restore(w, pi.entries);
    await waitFor(() => w.log().every((r) => !alive(r.pid)));
    await waitFor(() => timersLeft().length === 0, 1000);
    expectNoneLeft();
  });
});
