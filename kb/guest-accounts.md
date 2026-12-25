---
anchors: [src/core/guest-accounts.ts#GuestAccounts, src/core/reach.ts#givenAccounts, src/core/reach.ts#ownProfiles, src/core/session.ts#Session.nextProfile, src/core/session.ts#Session.listedStart, src/tui/guest-accounts.ts#startAccounts]
date: 2026-12-25
---
# A guest's sessions run on the owner's list of accounts, in order, and never off it

The owner orders profiles per guest, or once for every guest without a list, on the devices
screen (`p - accounts`, or the `accounts for guests` row). A new session of the guest starts on
the first that is signed in and not known to be at its limit. At a limit the turn moves to the
next one, as `switchOnLimit` does, even when that is off. The core's own `switchOrder` never
applies. A session off the list moves at its next turn. A profile gone or signed out is skipped
and logged once. A guest may pick among the accounts it was given, a shared session's pool's or its own list, and
in a session shared with it that is all it changes. Its picker shows the rest as unavailable.
**Why:** stored in `guest-accounts.json` beside `notes.json`, not in it: a list is read by
sessions, a note by clients, and a bad note must not lose lists. **Rules out:** a guest choosing
an account it wasn't given, since the owner's accounts pay.
