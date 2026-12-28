---
anchors: [src/tui/views/frame.ts#newBelowAt, src/tui/mouse.ts#onMouse]
date: 2026-12-28
---
# Text that arrives while scrolled up is marked in the middle of the prompt rule

Scrolled away from the end, the transcript stays put as text arrives, and `↓ new below` (the
`newBelow` glyph) sits centred on the rule over the prompt box. A click on it, or ctrl+end, goes
to the end. **Why:** that is where the eye rests while typing, so the mark is seen. In the pane's
bottom corner it went unnoticed. The side pane keeps its mark in its own corner, since the
prompt rule belongs to the main transcript.
