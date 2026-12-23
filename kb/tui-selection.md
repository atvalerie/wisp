---
anchors: [src/tui/selection.ts#pressTranscript, src/tui/selection.ts#dragSelection, src/tui/selection.ts#releaseSelection, src/tui/selection.ts#selectedCols, src/tui/mouse.ts#clickRow]
date: 2026-12-23
---
# A left drag selects transcript text, and a click acts on its release

`state.selection` holds two cells as transcript row and pane column. Between them it is line-wise
like a terminal, whole rows in the middle, and the column is clamped to the pane, so the sidebar,
the side pane and the bar are never in it. Past the top or bottom edge each motion scrolls a row.
The release copies the text, trailing spaces cut per line, through OSC 52 with `copied N lines`,
and the cells stay on the `selection` role until the next click, key or wheel. A press in the
transcript waits for the release: on the same cell it is a click (`clickRow`). **Why:** Shift-drag
selects the whole screen, sidebar included. Acting on the press would expand a tool call under
every drag that starts on one.
