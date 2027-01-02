---
author: Jiali-Xu-23
---
`open-pstack` now ignores relative values in `XDG_DATA_HOME` and `MINIMAX_DATA_DIR`, falling back to `~/.local/share` and `~/.minimax`. Per the XDG Base Directory Specification, a relative `XDG_DATA_HOME` must not be honored; previously, staging into a relative path wrote into the current working directory and left dangling skill links under `~/.agents/skills/`.
