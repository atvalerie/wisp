---
anchors: [src/core/handler.ts#memberMay, src/core/session-notes.ts#SessionNotes.takeForAgent, src/core/session-notes.ts#notesBlock, src/core/session.ts#Session.start]
date: 2026-12-23
---
# A note for the agent goes before the next prompt, once per version, and not into the log

When a prompt starts, the agent gets the session's notes marked `forAgent` whose version it has
not been given, whole, in one `<session-notes>` block before the prompt text. What each agent was
given is kept with the notes, so a restart does not repeat them. The `prompt` event keeps the
text as typed. An empty note, or one turned off, is not sent. A pool member may not write,
mark or delete one, since it reaches the agent whatever the mode (kb/pools.md).
**Why:** an agent reads only its conversation, and sending every note each turn would fill its
context with the same text. Keeping the block out of the log keeps the transcript what people
typed. **Rules out:** a system prompt change, which needs a new conversation (kb/prompt-append.md).
