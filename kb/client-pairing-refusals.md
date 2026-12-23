---
anchors: [src/client/channel.ts#pair, src/client/channel.ts#STRANGE, src/client/lines.ts#connectOver, src/client/cli.ts#pairCommand, src/web/pairing.ts#startPairing, src/web/main.ts#takeHash]
date: 2026-12-12
---
# Pairing always ends in a said result, and a message type a client does not know goes by

Before a pairing is approved anything may be answering. `pair()` checks each line: a line that is
not JSON, not an object or a known message with the wrong fields refuses with `STRANGE` and stores
nothing. A well formed message of a type it does not know is let go by, since a newer core may send
a keepalive while a code waits, and `pong` is named as one to let by. Whatever throws inside `pair()`, `wisp pair` or the page's
`startPairing` ends as the plain reason, never a stack trace or a page left on "pairing". After
the welcome a connection drops lines that are not messages and hands unknown types on as status,
which both clients ignore. A page that cannot start says so in place of its screen.
**Why:** a hostile or newer answerer must not crash a client or leave it waiting. **Rules out:**
refusing a core for being newer than its client.
