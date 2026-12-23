---
anchors: [src/tui/note.ts#noteAction, src/tui/note.ts#noteArrived, src/tui/note.ts#noteHead, src/tui/note.ts#noteRows, src/tui/note.ts#noteAction, src/tui/note.ts#startNoteEdit, src/web/note.ts#noteEl]
date: 2026-12-23
---
# A guest reads the note wrapped at the top of a new session, and the owner writes it in the prompt box

A guest sees `note from <computer>` and the note word-wrapped under it, at most 6 lines, at the top
of a new session, above the centred lines. Only a note that does not fit ends in an ellipsis and
`/note - read`. Over an open session a new note is a one-line notice, with `/note - read` when
it is cut. `/note` opens it whole, wrapped to the width at each frame. At the computer that runs
the agents, `/note` opens /devices on its `note for guests` row, where enter writes the note for
every guest in the prompt box, and `n` on a guest's row writes that guest's. The web page wraps it and hides it until it changes.
**Why:** a letter key would swallow the first letter of a prompt, and whether the note is cut
depends on the width. **Rules out:** a key on the prompt that reads the note.
