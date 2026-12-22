---
anchors: [src/tui/link.ts#startLink, src/tui/build.ts#ownBuild, src/tui/views/status.ts#statusLine]
date: 2026-12-13
---
# A core of another build is named in the status line and left running

At connect the UI compares `welcome.core` with its own build id. When they differ the `core`
segment shows `the core is older than this wisp` in `warn` and the `wisp restart` hint dim, for as
long as that connection lasts, ranked just after the connection state. **Why:** a core keeps
running across updates, so a new UI can talk to an old one. Restarting would stop agents the
person may be waiting on, so the UI only says so. Only for the local side: a program on another
computer rarely has the same build, and nobody there can restart this one.
