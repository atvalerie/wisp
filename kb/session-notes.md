---
anchors: [src/core/session-notes.ts#SessionNotes, src/core/session-notes.ts#notesPath, src/core/handler.ts#handle, src/core/reach.ts#OWN_RULES, src/protocol.ts#SessionNote]
date: 2026-12-23
---
# A session's notes live beside its log, and every change goes to everyone attached

`<data>/sessions/<id>.notes.json` holds a session's notes (at most `NOTES_MAX`, each at most
`SESSION_NOTE_MAX` characters, control characters but line breaks and tabs dropped) and what
each agent was given. It is written through `replaceFile` a second after a change, and at close,
and `removeSessionFiles` deletes it with the session. `attach` sends `session_notes` before any
change, then the session's subscribers carry `session_note`, `session_note_edit`,
`session_note_agent` and `session_note_deleted`. The four are `shared` in `OWN_RULES`, so pool members use them too.
**Why:** notes change on every key, so they are not events: the log would grow by a line per key
and replay them all. **Rules out:** a file per note, and the owner's notes for guests
(`notes.json`, kb/guest-notes.md), which are another feature.
