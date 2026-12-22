---
anchors: [src/core/shared-session.ts, src/core/session.ts#Session.address, src/core/session.ts#Session.addressee, src/core/session.ts#Session.told, src/client/transcript.ts#Transcript.speaker]
date: 2026-12-22
---
# Claude and Codex can share a session, one working at a time

A session starts with one agent. A prompt that begins `@codex` or `@claude`, or picking the other
agent's account, brings the other in and records `agent_addressed`. Prompts with no name go to the
last one addressed. The mode and folders go along. A model and an effort are each agent's own.
Each keeps its native conversation, so a prompt to one that missed turns starts with them: prompts,
replies and changed files, no tool output (`missed`). The log keeps the prompt as typed.
**Why:** the owner wants to change agent mid-session, and neither program can read the other's transcript.
They share a folder, so a prompt to one waits while the other works.
**Rules out:** copying a conversation into the other's format, which is private to each program,
both answering every prompt, which spends two accounts, and agents that address each other, since
`ask_agent` does that (cross-agents). A guest's session gets the other only from its owner's list.
