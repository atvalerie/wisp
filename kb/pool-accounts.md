---
anchors: [src/core/pools.ts#guestList, src/core/pools.ts#poolAllowance, src/core/session.ts#Session.guestList, src/core/session.ts#Session.byMember, src/core/session.ts#Session.moveThenPrompt, src/core/guest-plan.ts#guestPlan]
date: 2026-12-25
---
# A pool's accounts run its sessions, and its members' own sessions too

A session in a pool with accounts runs its members' turns on them, in order, whoever's computer
it is on. The owner's prompts (at the core or a device of full access), other sessions' messages
and the core's compaction keep the owner's account, and a member's next turn moves it onto the
pool's. A move onto another provider's account drops the model for that account's default, since
the model left is a name the new one cannot run. A member's own sessions run on its own list then
its pools' accounts, or the pools' accounts alone, before the list for every guest. A pool's
`share` is percent points of each of its accounts' windows for the pool together, split evenly
among its members. A member's allowance is its own if set, else the sum of its pools' splits, else
its part of the general pool.
**Why:** friends share usage the owner set aside for them, in shared work and their own alike.
**Rules out:** counting only shared sessions against the pool, which would let a member spend the
pool's accounts on its own sessions outside any share.
