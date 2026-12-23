---
anchors: [src/wire/note-edit.ts#transformEdit, src/client/note-sync.ts#notePushed, src/client/note-sync.ts#editHere, src/core/session-notes.ts#SessionNotes.edit]
date: 2026-12-23
---
# Note edits are single replaces moved past each other, with the core's order winning

An edit is `{ at, remove, insert }` against the version the client last applied. The core keeps
each note's last `EDITS_KEPT` edits, moves a late edit past those made since with
`transformEdit`, applies it and pushes it with its new version and the sender's tag. Edits apart
shift. Edits that overlap or start at the same place become one replace of both ranges keeping
both inserts, the one the core applied first before the other. A client applies its typing at
once, has one edit out at a time, and sends what it typed meanwhile as one replace when its tag
comes back, moving both past others' edits. An edit older than the kept ones, or past the limit,
gets the whole note back as a `session_note` push to that client, in order with the rest.
**Why:** one server ordering needs only two edits to commute, which a property test checks.
**Rules out:** a CRDT (a dependency, ids per character), and a reply-only resync, which could
reach the client after a push it had already applied.
