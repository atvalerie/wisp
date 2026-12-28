---
anchors: [src/tui/invite.ts#invite, src/tui/invite.ts#INVITE_ROWS, src/tui/invite.ts#ticketPanel, src/tui/invite.ts#inviteRows, src/tui/device-link.ts#deviceRequest]
date: 2026-12-26
---
# /invite asks who it is for, then makes a worker ticket

`/invite`, and the devices screen's invite row, first ask who it is for: "Someone else", the
default, sends `create_ticket { worker: true }` and pairs a device of `own` reach. "My own
computer" adds `reach: "all"`. The ticket goes to the clipboard as one line through OSC 52
(`state.toCopy`). The panel is two lines, `ticketPanel`: the kind with `copied` and the time
left, then `wisp join <ticket>`, its middle cut when it would wrap. Expired it is one line,
`Invite expired   enter - new one`. Used, the screen closes. On a device that may not approve,
`/invite` is a notice naming the computer (kb/owner-devices.md). The web page's `/invite` and the
devices screen's `Invite someone` ask the same and show the line whole, wrapped, to tap and copy.
**Why:** a friend's machine must not reach the owner's sessions (see device-reach). The owner
found the old six-line panel too much to read.
**Rules out:** an invite whose reach is guessed from who asked, and lines that explain it.
