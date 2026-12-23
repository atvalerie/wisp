---
anchors: [src/core/session.ts#guestMayPrompt, src/core/session.ts#Session.memberRefusal, src/core/config.ts#GuestModes, src/core/handler.ts#handle, src/tui/views/settings-remote.ts#remoteRows]
date: 2026-12-24
---
# A guest prompts a shared session only in the modes the owner allows

`[remote] guestModes` is `ask` by default: Ask, Plan and Strict, where nothing runs that the
session's people didn't allow. `auto` adds Auto and Accept edits, and `any` every mode, Yolo too.
/settings changes it under "guests prompt in". A refused guest is told the mode and that the owner
can allow it, and the session's own people attached to it get `guest_refused` as a notice.
**Why:** a guest's prompt runs commands on the owner's computer, so the owner decides how much
runs unasked. A friend who is trusted gets Auto with one setting.
**Rules out:** a choice per guest or per session, which nobody asked for yet, and a silent refusal
that left the guest with a sentence about their own computer.
