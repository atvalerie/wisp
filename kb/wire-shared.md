---
anchors: [src/wire/noise.ts#Handshake, src/wire/pairing.ts#pairingCode, src/wire/dial.ts#dial]
date: 2026-12-23
---
# src/wire is the third shared thing, beside protocol.ts and build.ts

`src/wire/` holds what both ends of the encrypted channel need: the handshake, framing, the
pairing code, tickets, `dial`, the relay's paths and close codes (`relay.ts`), the cleaning of
peer text for logs (`text.ts`) and how session note edits apply (`note-edit.ts`). It imports only itself, `../protocol.ts` and `@noble/*`: no
Bun, no Buffer, no node modules, nothing from `src/core` or `src/tui`. A test checks that. The
browser client of step 3 will load the same files. `dial` returns whole JSON lines each way, so
`src/client/connection.ts` can run over it as over the Unix socket.
**Why:** one implementation of the channel means the phone and the core cannot disagree.
**Rules out:** a second copy of the handshake for the browser.
