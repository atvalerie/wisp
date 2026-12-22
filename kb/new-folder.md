---
anchors: [src/core/folders.ts#makeFolder, src/worker/files.ts#makeFolder, src/worker/paths.ts#folderNameProblem, src/core/reach.ts#OWN_RULES]
date: 2026-12-13
---
# A new folder is made by the computer it is on, and never offered to the agent

`make_folder` names a parent folder and a name, which may hold `/` (and `\` on Windows) but no
`..` and no whole path. On the computer that runs the agents the core makes it inside the parent,
links resolved. The local socket may make one anywhere. Any other device of full access makes
one only inside the home folder of the user the core runs as. On another computer the core asks
its worker with the `folder` operation, confined like its file tools. A guest may only name its
own worker (`create` in `OWN_RULES`). An existing folder is fine. A file of that name is refused.
**Why:** a person starts a project from wisp without a shell, and the agent's tools stay as they were.
**Rules out:** a `folder` tool for the agent, and anywhere on the disk for a device elsewhere.
