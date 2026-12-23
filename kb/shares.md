---
anchors: [src/core/shares.ts#Shares, src/core/reach.ts#seesSession, src/core/reach.ts#inSharedFolder, src/core/handler.ts#handle, src/tui/share.ts#shareRows]
date: 2026-12-23
---
# One person gets a session or a folder through /share, and pools are for groups

`shares.json` holds sessions and folders of the core's machine shared with one guest each. A shared
session is theirs to see and prompt as a pool member's is. In a shared folder they see every session
of the core's machine and start their own, which begins in `default` so the owner approves each tool.
Paths are compared after links are followed, so a link inside the folder can't lead out of it.
/share lists every paired device under People and the session's folder. One of full access sees
everything already, so its row says to make it a guest on /devices.
**Why:** the owner wanted to work with one friend in one folder without a pool for each person.
**Rules out:** folders on a guest's own worker, which it lends itself, and sharing with full-access
devices, which would change nothing.
