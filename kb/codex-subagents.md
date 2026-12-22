---
anchors: [src/core/codex-subagents.ts#CodexSubagents]
date: 2026-12-22
---
# Each turn of a Codex subagent is one subagent of the session

A Codex subagent is a thread of its own on the same connection. Its first turn is the subagent with the
thread's id, a later one `<thread>:2` and so on. It can speak before the spawn call that names it
has ended, so it takes the oldest open spawn as its call. Its tokens count to the session's turn.
When Codex starts a turn by itself because one finished, that is a `woke`.
**Why:** a subagent in wisp starts and ends once, and Codex keeps its agents for more work.
