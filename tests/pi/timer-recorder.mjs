// omo, a Pi fork, closes every timer an extension's own code armed and still
// holds once its session_shutdown handlers return, and warns on stderr that the
// extension left handles open. This recorder counts timers the way omo does: a
// setTimeout counts until it fires or is cleared, a setInterval until it is
// cleared, and only one armed by code under plugins/pstack/pi counts.
import { expect } from "bun:test";
import { join } from "node:path";

import { pluginRoot } from "./harness.mjs";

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

export function recordTimers() {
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

// Each test file registers this with afterEach: a hook registered here would
// run only for the first file that imports this module.
export function stopRecording() {
  Object.assign(globalThis, native);
  armed.clear();
  recorded = 0;
}

export const timersLeft = () => [...armed.values()];

// A recorder that saw no extension timer at all would pass vacuously.
export function expectNoneLeft() {
  expect(recorded).toBeGreaterThan(0);
  expect(timersLeft()).toEqual([]);
}
