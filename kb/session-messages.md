---
anchors: [src/core/session-messages.ts#sessionMessages, src/core/message-tools.ts#messageTools, src/core/message-tools.ts#messageDecision, src/core/message-tools.ts#messageGuard, src/core/peer-text.ts#peerText, src/core/session.ts#Session.deliver, src/core/session.ts#Session.linkPeer]
date: 2026-12-25
---
# Agents message other sessions with message_session, and nobody waits

`sessions` lists what this session can reach and `message_session` sends by id or exact title.
The receiving session takes it as a person's prompt by its agent: a turn when idle, else queued and
handed over after the current tool call. It is logged as a prompt with `from`, and as `peer_sent` in
the sender, so both people see it. The agent reads a head naming the session and saying it is that
agent's request, never the person's. The first message of a pair asks the sender's person in every
mode but yolo: "Always allow" records `peers_linked` in both logs and later ones go freely. Plan
mode, dontAsk without a link, and subagents send none. A guest's session reaches only what its
guest sees (`seesSession`). **Why:** the owner relayed between sessions by hand. A message from a
peer must not carry the person's authority. **Rules out:** waiting for the reply, which would hold
a turn open on another agent.
