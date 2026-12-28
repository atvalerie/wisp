---
anchors: [src/tui/folds.ts#shownSessions, src/tui/folds.ts#toggleFold, src/tui/folds.ts#lastActive, src/tui/folds.ts#foldKey, src/tui/views/sidebar.ts#placesOf, src/tui/mouse.ts#onMouse]
date: 2026-12-27
---
# Sidebar folders fold, list their newest sessions, and the one worked in last comes first

A folder lists its newest `[layout] folderSessions` sessions (8, 0 for all), then `… N more`,
which a click opens for the run. `f` on a picked folder, or a second click on it, folds it to one
row marked `▶` with its count. Folds are kept per core, computer and folder in `folds.json` in the
client's state folder, beside `sizes.json`. The open session shows in a folded or capped folder.
With `[layout] foldersByActivity` (on), each computer's folders go by `lastActive`, now while an
agent there works or waits, so empty ones go last.
**Why:** the owner's home folder held so many sessions that the projects under it scrolled away.
**Rules out:** dragging folders into an order, which needs a kept order per folder and fights the
activity order. A second click on a picked row did nothing before, so it was free.
