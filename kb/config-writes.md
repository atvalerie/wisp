---
anchors: [src/core/handler.ts#handle, src/core/config-check.ts#editProblem, src/core/config-check.ts#editsProblem, src/config-edit.ts#applyEdit]
date: 2026-12-26
---
# The core writes its own tables of the config file, a client writes the rest

`[theme]`, `[layout]`, `[keys]` and `[menu]` belong to the client's machine and the client writes
them. `[agent]`, `[profiles.<name>]` and `[remote]` belong to the core's machine. `set_config`
writes one of their keys, or removes a profile, checked by `editProblem` and then read back, so
the reload pushes are the confirmation. `edits` takes a list, checked whole by `editsProblem`,
written once and reloaded once: one refused edit, `local_only` included, refuses all. The comment-keeping writer moved to `src/config-edit.ts`,
shared like `protocol.ts`, so both sides use one copy. A remote device may set `[agent]` and
profile labels. Folders, agents and removals need the owner's own devices (kb/owner-devices.md),
and `[remote]` the core's machine.
**Why:** a client elsewhere has no file to write. One writer keeps both sides' edits alike.
**Rules out:** a client writing core tables straight into the file when it is elsewhere.
