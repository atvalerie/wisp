---
anchors: [src/tui/reach.ts#placeOwn, src/tui/reach.ts#ownRefuses, src/client/reach.ts#replyText, src/web/where-to.ts#pickedFolder]
date: 2026-12-13
---
# A guest is shaped for working on its own computer

The welcome's `reach` is kept per core, `own` being a guest. When the core lists this device's
own computer, `placeOwn` sends new sessions there: always for a guest, as the default for the
owner's own computers, which may still pick another folder in the list. A guest is not offered
/invite, /profile or the core's settings, nor /invite away from that computer, and typed they
answer in one sentence. A `forbidden` reply shows the core's own words, since a guest is
refused for several reasons now (a session's mode, a folder not shared). A guest's page cannot share a folder, so with no folder of its own it says to open
wisp in a folder on that computer.
**Why:** a guest can do nothing else, so the client offers nothing else.
**Rules out:** a client that shows the owner's settings and fails on each.
