// omo, a Pi fork, closes every timer an extension's own code armed and still
// holds once its session_shutdown handlers return, and warns on stderr that the
// extension left handles open. This file records timers the way omo does: a
// setTimeout counts until it fires or is cleared, a setInterval until it is
// cleared, and only one armed by code under plugins/pstack/pi counts.
import { afterEach, describe, expect, test } from "bun:test";
import { join } from "node:path";

import { registerOneShot } from "../../plugins/pstack/pi/one-shot.ts";
import { fakeCtx, fakePi, pluginRoot, useWorld } from "./harness.mjs";

const setup = useWorld();
const extensionDir = join(pluginRoot, "pi");
const native = { setTimeout, setInterval, clearTimeout, clearInterval };
const armed = new Map();
let recorded = 0;

// The frame that called the timer function: omo charges a timer to its creator.
const creator = () =>
  new Error().stack
    .split("\n")
    .slice(1)
    .find((line) => !line.includes(import.meta.path)) ?? "";

function recordTimers() {
  const record = (arm, once) =>
    function (callback, ...rest) {
      const at = creator();
      if (!at.includes(extensionDir)) return arm(callback, ...rest);
      const handle = arm((...args) => {
        if (once) armed.delete(handle);
        callback(...args);
      }, ...rest);
      armed.set(handle, at.trim());
      recorded++;
      return handle;
    };
  const release = (clear) => (handle) => {
    armed.delete(handle);
    clear(handle);
  };
  globalThis.setTimeout = record(native.setTimeout, true);
  globalThis.setInterval = record(native.setInterval, false);
  globalThis.clearTimeout = release(native.clearTimeout);
  globalThis.clearInterval = release(native.clearInterval);
}

afterEach(() => {
  Object.assign(globalThis, native);
  armed.clear();
  recorded = 0;
});

// A recorder that saw no extension timer at all would pass vacuously.
function expectNoneLeft() {
  expect(recorded).toBeGreaterThan(0);
  expect([...armed.values()]).toEqual([]);
}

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
});
