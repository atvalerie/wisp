---
anchors: [src/core/permission-modes.ts#modesFor, src/core/server.ts#startCore]
date: 2026-12-11
---
# The welcome names each backend's modes

`welcome.modes` maps a backend to its permission modes (`id`, `name`, `description`), the same list
`agent_options` gives. A face can show `acceptEdits` as "Accept edits" from the first frame after a
restart, without asking for options and so without starting a probe process. The list is fixed per
core: it changes only with `--allow-bypass`.
**Why:** `agent_mode` and `SessionInfo` carry the id only, and a name on every event would repeat it.
**Rules out:** a name on `agent_mode` (old logs lack it) and a request just for mode names.
