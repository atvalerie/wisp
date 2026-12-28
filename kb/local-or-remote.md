---
anchors: [src/core/peer.ts#Peer, src/core/handler.ts#profilesFor]
date: 2026-12-26
---
# A connection is local or comes from an approved device, and welcome says which

`welcome.local` is true on the Unix socket. A remote connection carries `device` and acts as the
owner from that device, which events show in `by.device`. `home` and `cwd` give the core
machine's home folder and the folder the core started in, for new sessions and short paths.
Refused remotely with `local_only`: image paths, `shutdown` and `[remote]`. Managing devices,
pools, MCP and folders is for approver devices: see approvers and kb/owner-devices.md. Account
emails reach a remote device only with `[remote] showEmail = true`, and never a log.
Signing in to Claude stays a local act: nothing in the protocol starts it.
**Why:** a phone cannot use a path on the core's machine, and a stolen phone should not stop the
core, approve more devices or move where the core listens.
**Rules out:** treating remote devices as a second kind of user before roles exist.
