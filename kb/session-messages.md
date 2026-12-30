---
anchors: [src/core/session-messages.ts#sessionMessages, src/core/message-tools.ts#messageTools, src/core/message-tools.ts#messageDecision, src/core/message-tools.ts#messageGuard, src/core/peer-text.ts#peerText, src/core/session.ts#Session.deliver, src/core/session.ts#Session.linkPeer]
date: 2026-12-25
---
# Agents message other sessions with message_session, and nobody waits

`message_session` sends by id or exact title. The receiver takes it as a prompt by its agent: a
turn when idle, else after the current tool call. It is logged as a prompt with `from`, and as
`peer_sent` in the sender. The agent reads a head saying it is that agent's request, never the
person's. A pair's first message asks in every mode but yolo, and "Always allow" records
`peers_linked` in both logs. Plan mode, dontAsk without a link, and subagents send none. A guest's
session reaches only what its guest sees, and the owner's leave a guest's alone unless linked.
`sessions` lists this folder's and linked ones, `all` the rest, never a blank one. Each line names the model and the account unless it is the default, so a session can pick which one to hand work to.
**Why:** the owner relayed between sessions by hand, and a peer must not carry his authority. The
full list held 150 sessions across other people's computers. **Rules out:** waiting for the reply,
which would hold a turn open on another agent (an unfinished turn says so: kb/peer-turn-ended.md).
