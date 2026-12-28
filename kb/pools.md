---
anchors: [src/core/pools.ts#Pools, src/core/reach.ts#seesSession, src/core/session.ts#Session.memberRefusal, src/core/handler.ts#handle]
date: 2026-12-26
---
# A pool is a group of guests who open the sessions shared with it

`pools.json` holds pools the owner's own devices make (kb/owner-devices.md): a name, member devices, accounts and a share.
`share_session` puts a session in one pool, from the core's machine, a device of full access, or a
guest for its own session and a pool it is in. A member then lists, opens and prompts it
(`shared` in `OWN_RULES`), but answers no asks and changes no mode, title aside. Its prompt runs only
in the modes `[remote] guestModes` allows, Ask or Plan by default (kb/guest-modes.md).
Its turns count against its own allowance. A guest's own sessions stay its own.
**Why:** the owner wants friends to work in one session, as in Zed's collaboration, without a
friend's turn running commands unasked on someone else's computer.
**Rules out:** sharing with single devices, which a pool of one already does.
