---
anchors: [src/core/snapshots.ts#Snapshots, src/core/session.ts#Session.saveThenGo, src/core/session.ts#Session.endTurn, src/core/handler.ts#handle]
date: 2026-12-24
---
# Files are saved before each prompt in a git repository of wisp's own

One repository per folder in `<data>/snapshots/`, the folder its work tree, so the project's .git
is never touched. Before the agent gets a prompt its folder is saved as `p<seq>`, and after each turn
as `end`, which the picker compares with the folder to count changes made outside the agents. Git stores
each file's content once, so an unchanged file costs nothing more. Measured on 3000 files (12 MB):
160 ms the first time, then about 20 ms a prompt, and eleven snapshots took 13 MB.
`git add -A` runs without a path list, which made it 30 times slower. Only sessions on the core's
machine are saved, and none without git: there a rewind is of the conversation only.
**Why:** a rewind must undo Bash and Codex too. **Rules out:** Claude Code's file checkpoints,
copying files (no dedup), and stashes or commits in the project's own repository.
