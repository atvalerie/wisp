---
anchors: [src/core/codex-worker.ts#workerThread, src/core/codex-worker.ts#LOCAL_ITEMS]
date: 2026-12-22
---
# A Codex session on another computer has no machine here

`environments: []` leaves Codex without a shell, a patch tool or a folder. It is sent with every
turn too, since a resumed thread gets this machine back without it. Its other tools, the owner's
MCP servers and AGENTS.md of the project are off, and the prompt is wisp's. A guest's thread is Codex's isolated kind
(`isolatedDynamicTools`), which must be ephemeral: when its process ends, the next prompt starts
fresh and says so. Checked on 0.179.0 with a recording model: no path of this machine in any
request, the owner's own `AGENTS.md` only in the owner's sessions, and a made up `exec_command` call refused. An item
that acts here stops the turn. Codex's own subagents are off, as they would not get the wisp tools.
**Why:** what a worker session promises must hold for each agent (kb/worker-tools-off.md, kb/worker-privacy.md).
**Rules out:** keeping a guest's conversation at the cost of what isolation leaves out.
