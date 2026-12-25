---
anchors: [src/core/claude-fork.ts#claudeForkPoint, src/core/claude.ts#claudeDriver, src/core/codex.ts#codexDriver, src/core/rewind.ts#RewindStore, src/core/driver.ts#DriverContext]
date: 2026-12-24
---
# Each turn ends with the backend's own point, kept beside the log for a rewind

A driver sends `conversation_point` before `turn_ended`, kept in `<id>.rewind.json` (newest 300).
Claude's point is the uuid of the turn's last main-chain entry (assistant, tool result or compaction
boundary), and a fork is `resume` with `resumeSessionAt` and `forkSession`. That is the SDK's rule
(sdk.d.ts `resumeDropsTurn`): fork at the kept turn's last entry. Codex's point is the turn id, and a
fork is `thread/fork` with `lastTurnId`. A fork Codex refuses starts a fresh thread, said as `fresh`.
**Why:** a protocol event cannot carry a backend's id (kb/claude-resume.md), and counting turns
would drift from the backend's own. **Rules out:** `resumeDropsTurn`, which checks the cut drops one
turn, where a rewind drops many. With no point kept, Claude's transcripts are read instead: the
fork goes after the last prompt kept, in the conversation it is in, so older turns keep context.
