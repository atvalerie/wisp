---
anchors: [src/core/pool-sight.ts#reshaped, src/core/pool-sight.ts#poolsSeen, src/core/reach.ts#forOwn]
date: 2026-12-26
---
# A guest that gains or loses a session through a pool is told at once

Every change to a pool or to a session's pool runs inside `reshaped`, which compares what each
connected guest sees before and after. A session it gained arrives as `session`. One it lost goes
as `session_deleted`, and its feed stops. Each guest gets `my_pools` (its pools, the other members
by name) and the owner's own devices the whole list as `pools` (kb/owner-devices.md). A revoked device leaves every pool.
**Why:** a client keeps a session until told it is gone, and must not keep reading one it lost.
**Rules out:** a new message for "hidden", since to that guest the session is gone.
