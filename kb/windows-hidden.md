---
anchors: [src/client/connection.ts#connectOrStart, src/core/snapshots.ts, src/units.ts#spawnIn]
date: 2027-01-01
---
# On Windows every program wisp starts is started with `windowsHide`

The core is started detached and hidden, so it has no console. A console program it starts
without `windowsHide` gets a window of its own. The snapshot before each prompt runs several git
commands, so each prompt opened a handful of git windows on a friend's computer. A test reads
`src/` and fails on a start without it. Left shown: sign-in in the person's own terminal, and the
tray, which starts only a terminal or the browser.
**Why a test:** nothing on Linux shows the mistake, and the next spawn would bring it back.
**Rules out:** giving the core a hidden console of its own, which its children would inherit.
Untried on Windows here, and Claude Code is already started hidden.
