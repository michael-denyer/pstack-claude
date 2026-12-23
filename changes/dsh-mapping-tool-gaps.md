---
author: maruthiprithivi
---

DeepSeek Harness's mapping now matches DSH 0.3.0-rc.4's subagent contract: children start in the caller's workspace and the tools take no `cwd`; `subagent` and `subagent_fork` return a child name for `send_message`; `wait_agent` is mapped; and `interrupt_agent` is documented as optional. The mapping now lists the skill folders DSH reads and the order it reads them in, so `reflect` sends an edited copy to the repository's `.agents/skills/` or to `${DSH_HOME:-~/.dsh}/skills/`, and never through the installer's link in `~/.agents/skills/`. A non-delegated SDK session with the schedule tools and an explicit scheduling request now counts as able to wake itself while a Host runs. Every other DSH session still counts as unable. Skills with DSH notes now point to the mapping when you invoke them directly, and say how to find it from a project-local copy.
