---
anchors: [src/core/session.ts#Session.blank, src/core/server.ts#BLANK_KEPT_MS, src/web/where-to.ts#placesOn, src/core/session-messages.ts#sessionMessages]
date: 2026-12-25
---
# A session nobody prompted is hidden, and removed at start after a day

A session is blank while it has no prompt, title, pool, link or notes: opening wisp makes one and
leaving it there keeps it. The terminal and the web page list a session once it has a title, or
while it is open, and `sessions` never lists a blank one. When the core starts it removes blank
sessions a day old with no per-person share. **Why:** 69 of 151 sessions on the owner's core were
blank. The web page and the agents listed them as "untitled", so finding a peer by title failed.
**Rules out:** removing them at once, which would take one someone just opened.
