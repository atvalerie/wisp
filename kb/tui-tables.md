---
anchors: [src/tui/markdown.ts#table, src/tui/markdown.ts#tableStart]
date: 2026-12-25
---
# A table is a grid whose cells wrap inside their columns

The terminal draws a markdown table in a square box (`┌┬┐ ├┼┤ └┴┘` from the theme's glyphs) with
the header bold. When the natural widths don't fit, the widest column gives a cell at a time until
they do, none under `COLUMN_MIN` (6) unless it was narrower, and each cell wraps in its own column.
A table may start right under a paragraph's last line with no blank line between, as GitHub reads it.
**Why:** agents write wide tables and often skip that blank line, and both came out as one paragraph
of pipes. **Rules out:** joining a row's cells into one wrapped line when the table is too wide,
which lost the columns.
