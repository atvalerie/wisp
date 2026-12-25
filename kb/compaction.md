---
anchors: [src/core/claude.ts#claudeDriver, src/client/transcript.ts#Transcript]
date: 2026-12-25
---
# A compaction is an event with its trigger and sizes

Claude Code's `compact_boundary` message becomes `compacted { auto, tokensBefore, tokensAfter? }`
from `compact_metadata.trigger`, `pre_tokens` and `post_tokens`. Seen on a real `/compact`:
`status: compacting`, then a `status` with `compact_result: "success"`, then `init`, the
boundary (`manual`, 25652 before, 7099 after), the summary as a user message, and a `result`
with zero usage and no `message_start`. The driver drops what it measured before, so the turn's
`agent_context` comes from Claude Code's count. `post_tokens` counts the messages only, so it is
kept on the event and not used as the context size. The transcript keeps the last one per agent.
One the core asked for while the session was idle has `idle: true` (kb/idle-compact.md).
**Why:** a person should see that the agent forgot details, and when.
**Rules out:** inferring compaction from a drop in context size. Automatic compaction is unverified.
