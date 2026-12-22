---
anchors: [src/wire/relay.ts#DEFAULT_RELAY, src/core/config.ts#unnamedRelay, src/core/config.ts#readRemote]
date: 2026-12-22
---
# Every core keeps a link to wss://wisp.wavedash.eu unless its config says otherwise

`[remote] relay` names another relay, and `relay = "off"` none. A relay named wrongly is reported and
not replaced by the default. `WISP_RELAY=off` turns the default off, which the tests do so that none
of them dials it. The listener for direct connections stays off until `listen` is set.
**What it costs:** the relay's operator sees each core's address, key, timing and sizes, never what
is sent (relay-trust). Anyone who has a core's key can ask it to pair, and is held as remote-threats
says until the owner approves.
**Why:** the owner's decision. An invite works on a new computer with nothing to set up.
**Rules out:** asking first, and one relay fixed in the program.
