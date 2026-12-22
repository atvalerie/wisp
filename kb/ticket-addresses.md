---
anchors: [src/core/remote.ts#remoteLayer, src/core/remote.ts#isPrivate, src/core/device-admin.ts#deviceRequest]
date: 2026-12-22
---
# A guest's ticket names the relay first and no private address

A ticket for the owner's own device lists the direct addresses, then the relay's: at home the direct
one is quicker. A ticket of `own` reach is for someone on another network, where `192.168.3.123` is
nobody or a stranger's device. While the relay is connected it lists the relay, then only public
direct addresses. Without the relay it lists all there is, since a guest may be in the same house.
**Why:** guests saw their wisp dial the owner's LAN address first. It cannot answer there, and it
tells them about the owner's network.
**Rules out:** the relay first for everyone, which would send home traffic through it.
