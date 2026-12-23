---
anchors: [src/core/codex.ts#codexDriver]
date: 2026-12-23
---
# Codex takes a prompt mid-turn by `turn/steer`

The app-server of Codex 0.179.0 has `turn/steer` (`threadId`, `input`, `expectedTurnId`,
`clientUserMessageId`), and a steered input becomes a `userMessage` item whose `clientId` is that
id: that item is when the driver says it was taken. A refused steer (the turn ended, or it is a
review or compaction: `activeTurnNotSteerable`) and one with no item by the turn's end wait for the
end as before. Codex has no request to take a steer back, so `withdraw` is absent.
**Why:** the same mid-turn prompt as Claude Code's, through Codex's own protocol.
**Unconfirmed** without a real run: that Codex sends the `userMessage` item for steered input.
