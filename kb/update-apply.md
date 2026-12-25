---
anchors: [src/update/apply.ts#pullMain, src/update/installed.ts#updateInstalled, src/update/installed.ts#recordInstall, src/update/cli.ts#howToUpdate]
date: 2026-12-25
---
# Updating is asked for, and only fast-forwards a clean checkout on main

`wisp update` and the update panel refuse local changes or another branch, then `git pull
--ff-only`, then `bun install --frozen-lockfile` only if `bun.lock` changed. An installed wisp
does the same in the checkout `wisp install` recorded in `install.json` beside its config, then
`bun run build:linux`, then the install's rename over the recorded path, only after a build that
succeeded. With no record, its checkout gone, or on Windows, it downloads the release instead
(kb/update-download.md), or says how to update by hand where none is built.
Nothing restarts: a restart ends running turns, so it says to reopen wisp and `wisp restart`.
**Why:** a merge or a stash would touch the person's own work. **Rules out:** baking the
checkout path into the program, and updating on its own.
