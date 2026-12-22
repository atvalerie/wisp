---
anchors: [src/core/remote.ts#LIMITS, src/core/pairing.ts#PAIRING_LIMITS, src/wire/text.ts#printable, src/wire/text.ts#hideEmails, src/core/handler.ts#profilesFor]
date: 2026-12-22
---
# The remote listener lets nobody act before approval, and caps what a stranger can cost

Anyone on the network can reach it, and through the relay anyone with the core's key. They cannot read or alter traffic (Noise XX, pinned key) or
act unapproved (only a reveal, else `forbidden`). Caps: 20 connections per address (an IPv6
/64) and 120 in all a minute, 16 handshakes at once, 10 s to a settled hello, 8 KiB before it is
let in, 8 waiting devices, 2 per address, 75 s of silence. Their text reaches the log printable,
capped, 5 refusals per address a minute. Emails go to a device only with `showEmail`, never to a
log, even inside a backend's error. Push is the only outbound HTTP: see push-exposure.
Accepted by the owner: a paired device is the owner, so it can start a session in any folder and
sees the core's data and config paths. Someone with several addresses can keep others from
pairing or connecting for a while: availability only. Not covered: whoever holds an approved
device or the owner's account on the core.
**Why:** the brief for remote work. A relay later sees only ciphertext of this same channel.
**Rules out:** listening by default, and any request before approval.
