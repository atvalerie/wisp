---
anchors: [src/core/claude-threads.ts#threadTools, src/core/claude-threads.ts#threadDecision, src/core/claude-threads.ts#threadGuard, src/core/threads.ts#threadsFor, src/core/handler.ts#newSession, src/core/driver.ts#SessionThreads]
date: 2026-12-22
---
# The agent starts a thread with start_thread and reads it with threads

A thread is a session in the parent's folder on the parent's computer, made like it and by the
same person, with `from` naming the parent. Its first prompt is by the agent, so a guest's caps
hold for it as for any turn its session's agent starts. The parent is not told when it ends:
`threads` gives each one's standing and its agent's latest reply when the person asks. Starting
one asks the person in every mode but yolo and is refused in plan mode, by a subagent, from a
thread, and on a computer that is away. Both agents have the same two tools, and
`SessionThreads` is the core's side of them.
**Why:** a thread spends the account and runs unwatched, and one that starts threads could run away.
**Rules out:** waking the parent when a thread ends, and threads of threads.
