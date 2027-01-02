---
author: Jiali-Xu-23
---
Fixes two Windows installer edge cases in `open-pstack`. `which()` now parses quoted `PATH` entries on Windows by splitting on semicolons outside double quotes and stripping quotes, so harnesses installed under quoted directories or directories containing semicolons are detected reliably. `cmd.exe` shim invocation now also escapes `=`, preventing `.cmd` and `.bat` paths containing `=` from being split as command delimiters.
