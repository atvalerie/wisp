---
anchors: [src/core/server.ts#startCore, src/core/guest-plan.ts#guestPlan, src/tui/views/status.ts#standingGroups, src/tui/views/status.ts#reserveGroups, src/web/bar.ts#standingParts]
date: 2026-12-18
---
# A limited device is told its own allowance, and its bar shows that in place of the account's

`standing` carries, for one account, each window's allowance, the device's estimate in percent points
and the owner's reserve. It goes to that device alone: at welcome, after each finished turn and when the
owner changes its limits. A guest gets the accounts of its list, a limited device of full access every
account. The `limits` segment then draws those windows under `yours`, and the account's own percent
appears only once it reaches the reserve, because that is when it stops the guest.
**Why:** the account's percent is the owner's number, while the allowance is the one a guest can act on.
**Rules out:** one broadcast, since each device's numbers differ and none may see another's.
