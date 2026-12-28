---
anchors: [src/worker/lent.ts#Lent, src/worker/paths.ts#confine, src/worker/paths.ts#lendProblem, src/core/add-dir.ts#nextFolders, src/core/session.ts#Session.changeFolders, src/core/claude-worker.ts#lentText, src/tui/add-dir.ts#addDirCommand]
date: 2026-12-26
---
# /add-dir: another folder, added only at the computer it is on

On the core's machine `/add-dir PATH` adds a folder to the session's agent (`agent_folders`, kept
in the log, so resume keeps it). Claude Code takes `additionalDirectories` at its start, so the
process ends and the next prompt resumes with it. Only the owner's own devices may ask
(kb/owner-devices.md), a path from elsewhere read on the core's machine (`corePath`). On another
computer the list is that computer's (`Lent`): `/add-dir` at its own screen or `--add-dir` on
`wisp join` and `wisp worker`, told to the core with `worker_folders`. Its tools accept a path in
any folder lent. Real paths are compared, and home, a folder holding home or a drive is refused.
The agent is told the folders at its start and again when they change. A path outside them is
refused with a message that names /add-dir. No ask per path.
**Why:** widening what a computer lends is that computer's person's call alone.
**Rules out:** a remote device, the owner's included, adding a folder on another computer.
