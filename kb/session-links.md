---
anchors: [src/core/links.ts#Links, src/core/pairing.ts#Pairing.hello, src/core/handler.ts#handle, src/client/kept.ts#SessionLink, src/tui/join-link.ts#keepLink, src/web/join-link.ts#joinLink, src/tui/join.ts#pairInvite]
date: 2026-12-23
---
# A session link lets anyone who holds it into that one session, with nothing stored for them

`share_link` makes a `wisp1s:` link for one session, kept in `links.json` until it is turned off or
the session deleted. A client keeps it with the core and puts it in every hello. The core then
admits the key as a visitor with `own` reach, sees only that session, and gives it the rights of a
pool member. Visitors live in memory and turning the link off closes them. A paired device
that holds a dead link still comes in on its pairing. The web page asks a name once and keeps it.
**Why:** the owner wants to hand one session to a friend with a link, no invite or pairing.
Presenting the link at each connect means turning it off takes the access away with nothing left
in the devices list. **Rules out:** pairing through the link, which would outlive it, and making
links from a guest, whose sessions stay among its pools.
