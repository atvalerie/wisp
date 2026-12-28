---
anchors: [src/core/outline.ts, src/client/earlier.ts, src/client/transcript.ts#Transcript.outlined, src/tui/earlier.ts, src/web/session.ts#drawTurns]
date: 2026-12-27
---
# A session opens on its last turns, and older ones come as an outline

The first attach asks for an outline with a budget of 512 KiB. The core sends the newest whole
turns that fit, at least one. Before them it sends each turn's prompt and end, the files it
changed, and the agents' state, but not its work. A running turn and an unanswered question stay
whole. The clients show the outlined turns as one row, and a scroll to the top or a click replays
the session into a staged view with 1 MiB more. That view takes the old one's place, and the
first turn that was there stays where it was on screen.
**Why:** a long session's log is 20 MB and 13,000 events, almost all tool output and thinking.
Over the relay a phone took up to a minute to open one. **Rules out:** the client keeping events
to splice older ones in, which costs every view its log, and a request for a range of turns,
since folding needs every event before them in order.
