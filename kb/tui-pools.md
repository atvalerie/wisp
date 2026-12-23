---
anchors: [src/tui/pools.ts#poolRows, src/tui/pools.ts#poolKey, src/tui/pools.ts#poolPageRows, src/tui/share.ts#shareRows, src/tui/views/sidebar.ts#poolRows, src/tui/views/sidebar.ts#isPicked, src/client/places.ts#computers, src/tui/link.ts#startLink]
date: 2026-12-23
---
# Pools are made on /devices, and the sidebar lists each above the computers

/devices at the computer that runs the agents lists each pool and a `new pool` row. A pool's page
picks members and accounts with space, orders accounts with the reorder keys, moves a share by 5
points with left and right, and saves it all in one `set_pool`. `/share` puts the open session in
a pool. The sidebar lists each pool under `⇄ <pool>`: its shared sessions, then `+ new session`,
which keeps the folder picked before it, so the next prompt starts there and is shared at once
(`newPool`). /new beside a shared session shares the new one too. A guest's sidebar never calls
another's computer away, since it is not told of them, and its /new stays on its own computer.
**Why:** pools are set up rarely, beside the devices they group. Work in them is daily, in the sidebar.
**Rules out:** listing a shared session under the machine that runs it.
