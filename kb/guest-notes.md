---
anchors: [src/core/notes.ts#Notes, src/core/notes.ts#cleanNote, src/core/handler.ts#handle, src/core/reach.ts#OWN_RULES]
date: 2026-12-26
---
# The owner's notes for guests live in notes.json, and each guest gets only the one it reads

`set_note` and `list_notes` answer the owner's own devices (kb/owner-devices.md): a guest is
refused by `OWN_RULES`, a device that may not approve with `local_only`. A note is at most 2,000 characters after `cleanNote` drops control
characters. A guest's welcome carries its own note, else the general one, with a version (a hash
of the text). After a change the core sends `note` only to a guest whose version differs, so no
guest learns that other notes exist. A device of full access gets none. The note goes to the
person only and never into a prompt.
**Why:** a file of its own in the data folder, not the config, because a note is several lines
of prose and the config is settings edited by hand. Not `devices.json` either, which a bad entry
turns off with the remote layer. **Rules out:** feeding the note to the agent.
