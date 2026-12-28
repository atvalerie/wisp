---
anchors: [src/core/feed.ts#feed, src/core/session.ts#Session.subscribe]
date: 2026-12-27
---
# Attach replays through one cursor, as fast as the client reads

`attach(from)` subscribes a `feed`: a cursor into the session's log that sends while the
connection's queue is under `LOW_WATER` (1 MiB) and resumes as it drains. A live event only moves
the cursor on, so replayed and live events keep their order however far behind the client is.
Deltas go out only once the cursor has caught up. The finished message replaces those missed.
The reply to `attach` is sent once the events stored at attach time are queued, so a client that
awaits it already holds them. A replay cut short by a later attach, a detach or the session's
end answers `cancelled`. `Session.attach` keeps the unpaced replay for in-process callers. An
`outline` thins what the cursor sends before its cut (kb/attach-outline.md).
**Why:** a log larger than the queue cap must still attach, and a slow link must not reorder.
**Rules out:** replaying the whole log in one tick into the queue.
