---
anchors: [src/web/link.ts#coreLink, src/web/link.ts#startLink, src/core/push.ts#pushService]
date: 2026-12-21
---
# A page out of sight lets its session go, and attaches again from its last event

On `visibilitychange` to hidden the page sends `detach` for the open session. Back in sight it
sends `attach` from the last event it has, and the core replays what it missed.
**Why:** the core pushes nothing to a device attached to the session, and iOS freezes a hidden
page without closing its socket. The core only saw it gone after 75 seconds of silence, so a
turn that ended within a minute of locking the phone was never pushed.
**Rules out:** closing the connection when hidden, which costs a new handshake on every return.
