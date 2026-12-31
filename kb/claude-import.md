---
anchors: [src/core/session-import.ts#importSession, src/core/session-import.ts#importChoices, src/core/claude-list.ts#claudeConversations, src/core/claude-history.ts#mainThread, src/core/claude-history.ts#claudeHistory, src/core/session-write.ts#writeSession]
date: 2026-12-31
---
# An imported Claude Code transcript becomes a wisp log written whole, then opened

`wisp import` copies the transcript (and its subagent folder) to the profile's
`projects/<folder>/`, hands it to that account (kb/claude-owner.md) and writes a log of
prompts, replies, tool calls, results and compactions with the transcript's times. The sidecar
gets the conversation id, so the next prompt resumes it. The thread shown is the one a resume
continues: back from the last main entry through `parentUuid`, across compactions by
`logicalParentUuid`. **Why written whole:** recording each event would push a turn-ended
notice per old turn. **Rules out:** the SDK's `getSessionMessages`, which reads only the
process's own config folder, not a profile's.
