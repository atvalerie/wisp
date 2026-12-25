---
anchors: [src/core/idle-compact.ts#IdleCompaction, src/core/session.ts#Session.compactIdle, src/core/session.ts#Session.guests, src/core/drafts.ts#Drafts.has, src/core/config.ts#IDLE_COMPACT_AT, src/core/config.ts#idleCompactProblem]
date: 2026-12-25
---
# An idle session past `[agent] idleCompact` compacts just before its cache expires

A turn that completes or is cancelled with the agent's context at or above the threshold starts a
wait of the cache's life less a lead, then the core sends `/compact`. A prompt, a rewind, a
person's model or profile change, archiving, or a draft with text cancels it. When it fires it
checks again: the session still there and not archived, no turn or queue, no draft, the worker
connected, the agent signed in, and not a guest's session, where the core does not spend for the
guest. A turn the core started waits for nothing, so it runs once per idle stretch. One wait per
session, for the agent whose turn ended last. Timers are in memory: a core restart drops them.
**Why:** once the cache expires the next prompt writes the whole context again, at twice the input
price for a 1-hour cache. Compacting while it is warm reads it at a tenth and writes only the
summary. Off by default, since it loses detail and is wasted if nobody comes back. `true` is 100k,
half a 200k window and below where Claude Code compacts on its own.
