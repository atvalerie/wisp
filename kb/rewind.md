---
anchors: [src/core/session.ts#Session.rewind, src/core/session.ts#Session.undoRewind, src/core/session.ts#Session.afterRewind, src/core/rewind.ts#hiddenBy, src/core/rewind.ts#lastRewind, src/client/transcript.ts#Transcript.apply]
date: 2026-12-24
---
# A rewind is a `rewound` event: the log hides, each agent forks at its last turn before the point

`rewind` goes back to just before a person's prompt. The folder goes back to that prompt's snapshot
(kb/rewind-snapshots.md), saved first as `undo`. Then `rewound { to }` is recorded, and clients and
the core read the events from `to` up to it as gone. Each agent's process ends, and its next start
forks its conversation after its last turn before `to` (kb/rewind-points.md). One with no turn
there starts fresh, and `missed` tells it what is left. `undo_rewind` gives the files, the
conversations and the turns back while no prompt ran since. A rewind while a turn runs is refused.
**Why:** the log stays append-only (kb/session-log.md), and forking keeps the old conversations
for the undo. **Rules out:** truncating the log, Claude Code's `rewindFiles` (its own edit tools
only, never Bash or Codex), and Codex's `thread/revert`, which cuts the thread itself.
