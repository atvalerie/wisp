---
anchors: [src/core/pools.ts#guestList, src/core/pools.ts#poolAllowance, src/core/session.ts#Session.guestList, src/core/guest-plan.ts#guestPlan]
date: 2026-12-23
---
# A pool's accounts run its sessions, and its members' own sessions too

A session in a pool with accounts runs on them, in order, whoever's computer it is on. A member's
own sessions run on its own list then its pools' accounts, or the pools' accounts alone, before
the list for every guest. A pool's `share` is percent points of each of its accounts' windows
for the pool together, split evenly among its members. A member's allowance is its own if set,
else the sum of its pools' splits, else its part of the general pool.
**Why:** friends share usage the owner set aside for them, in shared work and their own alike.
**Rules out:** counting only shared sessions against the pool, which would let a member spend the
pool's accounts on its own sessions outside any share.
