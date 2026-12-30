---
anchors: [src/core/session-messages.ts#leftText, src/core/session.ts#Session.endTurn, src/core/session-agent.ts#Agent, src/client/landmarks.ts#peerWay]
date: 2026-12-30
---
# A turn that took another session's message and ended unfinished tells that session

Each agent keeps the sessions whose message its running turn took. If the turn ends refused,
cancelled, failed or out of tokens, and the agent sent them nothing back, each gets a message
from wisp saying why. It comes as `from` with `notice: true`, so the agent reads it without the
"written by its agent" head and clients show `msg about session "X"`. A notice never earns a
notice back, and a turn retried on another profile tells nobody until the retry ends.
**Why:** nobody waits on a message (kb/session-messages.md), so a sender whose message was
refused heard nothing and slept for good. **Rules out:** telling it on every end, which would
wake it for turns that may still answer, and counting notices against `messageCap`.
