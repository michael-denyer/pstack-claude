---
author: maruthiprithivi
---

DeepSeek Harness's mapping now matches DSH 0.3.0-rc.4's subagent contract: children start in the caller's workspace and the tools take no `cwd`; `subagent` and `subagent_fork` return a child name for `send_message`; `wait_agent` is mapped; and `interrupt_agent` is documented as optional. The generator now records DSH's project skill directories and scheduler wake-up behavior, so `reflect` is no longer unknown and a non-delegated session with the schedule tools can wake itself while the Host runs when the user explicitly requests scheduling. Sessions without scheduling authorization or tools, including minimal and chat presets, and delegated sessions count as unable to wake themselves. Direct invocation of mapped skills now points to the DSH mapping through generated skill preambles, with a catalog lookup fallback when a project-local skill copy has no sibling mapping.
