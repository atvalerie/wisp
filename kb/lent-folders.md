---
anchors: [src/client/places.ts#computers, src/tui/lend-folders.ts#startAddFolder, src/client/lent-store.ts#storedLent, src/tui/lend.ts#keepAdded, src/core/handler.ts#withinLent]
date: 2026-12-27
---
# Each folder a computer lends is a sidebar row, and a session can start in any

`computers` lists a worker's `root` then its `folders` as rows, so a new session can start in any
of them. The sidebar then orders them by activity (kb/tui-folds.md). Sessions stay under the folder they started in. The core takes a `cwd` inside any lent
folder (`withinLent`). On that computer's own screen, with a folder of it picked, `a` asks for a
path to lend (`~` expanded, home and drives refused by `Lent.add`) and `x` takes back an added
one. The first folder stays: /folder moves it. Elsewhere the rows are read only and `a` and `x`
are text. Added folders are kept per core key in `lent.json` beside the client's keys and lent
again when wisp shares there next. The web page lists the same rows and can start a session in
any, with no add or remove.
**Why:** a person at their own computer works across their own folders.
