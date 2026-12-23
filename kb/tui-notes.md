---
anchors: [src/tui/notes.ts#notesKey, src/tui/notes.ts#notesArrived, src/tui/views/notes.ts#drawNotes, src/tui/views/frame.ts#geometry, src/web/notes.ts#notesEls]
date: 2026-12-23
---
# The session's notes open in the side pane's place, edited live

`[keys] notes` (`alt+t`) or `/notes` opens a pane at the side pane's share, which hides a subagent
pane while it shows and moves the same divider. Focused, it takes the keys: up and down pick,
enter opens a note in an editor that wraps at the pane's width, `n` makes one, `a` turns the
agent's copy on or off, `d` deletes after a `y`, escape goes back or closes. `paneFocus` gives
the keys back to the prompt. Others' edits move the cursor with the text it was at. The web page
shows the notes in a sheet of text boxes, redrawn only when notes or switches change.
**Why:** a pane beside the transcript lets people read the conversation while they write.
**Rules out:** a picker under the prompt, which is a list and closes on enter.
