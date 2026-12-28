---
anchors: [src/core/device-admin.ts#deviceRequest, src/core/pairing.ts#Pairing.redeem, src/core/server.ts#startCore, src/tui/pools.ts#poolKey, src/tui/invite.ts#inviteRows]
date: 2026-12-26
---
# A pool's invite pairs a guest and puts it in that pool in one step

A pool's page on /devices has an `invite` row. It sends `create_ticket { worker, pool }`, a guest's
ticket (`own` reach) that only the owner's own devices may make (kb/owner-devices.md). When the ticket is redeemed, the core
adds the new device to the pool before welcoming it, so its first list already holds the pool's
sessions. The panel reads `Invite to <pool>`. A pool deleted or full by then leaves the device
paired outside it, with a line in the log.
**Why:** the owner wanted to add someone to a pool who wasn't in the device list yet. Pairing
first and then picking them on the pool's page was two trips.
**Rules out:** a pool link with nothing paired. A member can be listed, given a share and removed.
