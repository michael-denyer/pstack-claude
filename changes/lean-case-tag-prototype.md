---
author: cleoanka
---

`statechart`'s Lean proof chart and report now pass a case tag named after a JavaScript `Object.prototype` member, such as a constructor called `toString` or `valueOf`, through unchanged. Before, `humanCaseTag` looked the tag up in a plain object, found the inherited function, and printed its text (`function toString() { [native code] }`) in edge labels, folded-case lines, and goal headings. A `lean-toolchain` pinned to `leanprover/lean4:valueOf` is now refused as an unsupported toolchain. Before, it passed the support check, and without `LEAN_SYSROOT` or a Lean on `PATH` failed with `Cannot read properties of undefined`.
