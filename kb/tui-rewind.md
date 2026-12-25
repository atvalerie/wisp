---
anchors: [src/tui/rewind.ts#openRewind, src/tui/rewind.ts#rewindRows, src/tui/rewind.ts#chooseRewind, src/core/reach.ts#OWN_RULES]
date: 2026-12-24
---
# /rewind lists the session's prompts, and asks before overwriting files changed by hand

The picker lists "Undo the last rewind" while there is one, then each person's prompt newest first
with who sent it and when. A prompt whose files were not saved says "files not saved", and a session
with no snapshots says "conversation only" in the title. When files changed since the agents' last
turn and the prompt's files were saved, enter asks first: "2 files changed since the agents' last
turn". Only the session's own people rewind: a guest, a pool member or a link's visitor is refused
(`session` in `OWN_RULES`). Everyone attached sees "rewound by <name>" in the transcript.
**Why:** the owner wants Claude Code's /rewind over both agents, and the question keeps hand-made
changes from going without a word. The undo still has them.
