// The question every session hook answers about `session hook: off`, in the
// form tools/runtimes.mjs declares for it. Off drops the mandate. A hook that
// injects the sheet's role lines keeps them with it off, since nothing else
// may put them in front of the agent (#640, #654, #670). Only a hook that
// takes nothing from the sheet may inject nothing with it off, or keep its
// other text.
import { expect, test } from "bun:test";

import { OBLIGED, SESSION_HOOK_OFF_FORMS } from "../tools/runtimes.mjs";

// `run(sheet)` runs `runtime`'s hook with `sheet` as its pstack-models.md, or
// with no sheet for null, and returns the text it injects, "" for none.
// `mandate` is text from the mandate the hook injects. `sheet` is role lines
// the runtime accepts, without a session hook line, and `roles` the lines the
// hook injects for them, its sheet note included: none for a hook that takes
// nothing from the sheet. A runtime that does not declare `tests` as proving
// its form throws, so a call cannot run under a form no row declares, and
// tests/runtime-obligations.test.mjs fails a declared file that never calls.
export function sessionHookOffCases(runtime, tests, { run, mandate, sheet, roles = [] }) {
  const declared = OBLIGED.find((subject) => subject.name === runtime)?.sessionHookOff;
  if (declared?.cases !== tests && declared?.windowsCases !== tests) {
    throw new Error(`tools/runtimes.mjs does not declare ${tests} as proving what session hook: off does on ${runtime}`);
  }
  const { form } = declared;

  test(`${runtime}: session hook: off ${SESSION_HOOK_OFF_FORMS[form]}`, async () => {
    expect(sheet.trim()).not.toBe("");
    const on = await run(`${sheet}session hook: on\n`);
    const off = await run(`${sheet}session hook: off\n`);
    expect(on).toContain(mandate);
    expect(off).not.toContain(mandate);
    // Whatever the form, a sheet line the hook injects with it on, it injects with it off.
    const dropped = sheet.split("\n").filter((line) => line.trim() && on.includes(line) && !off.includes(line));
    expect(dropped).toEqual([]);
    if (form === "keeps-roles") {
      expect(roles).not.toEqual([]);
      expect(roles.filter((line) => !on.includes(line))).toEqual([]);
      expect(roles.filter((line) => !off.includes(line))).toEqual([]);
      return;
    }
    // The hook takes nothing from the sheet: it injects the same with no sheet.
    expect(roles).toEqual([]);
    expect(on).toBe(await run(null));
    if (form === "silent") expect(off).toBe("");
    else expect(off.trim()).not.toBe("");
  });
}
