---
anchors: [src/tui/selection.ts#pressTranscript, src/tui/selection.ts#selectedText, src/tui/copy-marks.ts#copyRange, src/tui/inline.ts#wrap, src/tui/selection.ts#dragSelection, src/tui/selection.ts#releaseSelection, src/tui/selection.ts#selectedCols, src/tui/mouse.ts#clickRow]
date: 2026-12-25
---
# A left drag selects transcript text, and the copy is the text as written

`state.selection` holds two cells as transcript row and pane column, line-wise like a terminal,
the column clamped to the pane so the sidebar and the side pane are never in it. The release copies
through OSC 52. A message or prompt picked whole copies its own text, markdown included. Elsewhere
each row leaves out its drawing (border rules, spans marked `decor`, a prompt's head) and a row a
wrap made joins the one before, at a space or inside a word (`joined`). The cells stay lit until
the next click, key or wheel. A press on one cell without a drag is a click (`clickRow`).
**Why:** copying the screen's rows cut wrapped paragraphs into lines and took the `│` of code
blocks along. **Rules out:** mapping each cell back to the markdown, which the renderer would have
to track through every inline marker.
