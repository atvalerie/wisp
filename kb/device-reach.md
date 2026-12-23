---
anchors: [src/core/reach.ts#OWN_RULES, src/core/reach.ts#checkOwn, src/core/handler.ts#handle]
date: 2026-12-23
---
# A device of own reach touches only sessions on its own worker or shared with its pools

`OWN_RULES` holds, in one place, what a device of `own` reach may send, and `handle` checks it
before anything answers. `shared` types also open a session of a pool it is in (kb/pools.md) or
one a link let it into (kb/session-links.md). A type not named is closed, and the Record makes a
new request type a type error until decided. Sessions count as its own by the worker's device id,
even while the worker is away. It creates sessions only on its own connected worker, in its root,
and copies settings only from its own. It may change model, effort and the modes that still ask,
but not the profile, since the owner's accounts pay, nor bypassPermissions, even when allowed.
**Why:** a friend lending a folder prompted a session in the owner's home and ran a command there.
**Rules out:** any paired device driving every session, which suits only the owner's own devices.
