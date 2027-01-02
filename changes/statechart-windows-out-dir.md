---
author: Jiali-Xu-23
---
Fixes two Windows `--out` directory bugs in `statechart`. When `--out` targets a non-existent Windows drive or unmounted UNC root, the parent-directory walk now detects `path.dirname` root convergence and exits with an error instead of spinning in an infinite loop. When moving the finished staging directory into an existing empty `--out` directory on Windows, `statechart` now removes the empty target atomically with `fs.rmdirSync` before retrying `fs.renameSync` on `EPERM`, `EACCES`, or `EEXIST`, preserving race safety against concurrent writers and avoiding passing `undefined` to `path.join` when reporting a concurrent write.
