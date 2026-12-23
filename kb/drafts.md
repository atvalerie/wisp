---
anchors: [src/core/drafts.ts#Drafts, src/protocol.ts#DRAFT_MAX, src/client/drafts.ts#draftSender, src/client/drafts.ts#draftPushed, src/tui/drafts.ts#draftRows, src/tui/drafts.ts#draftNow, src/web/drafts.ts#shownDrafts, src/core/pool-sight.ts#SightDeps]
date: 2026-12-24
---
# What each person types in a session goes live to the others attached, and is never logged

A client sends `draft` as its prompt box changes, at most every `DRAFT_MS` and at once when it
empties. The core keeps the last text per connection in memory and pushes it to every other peer
attached, keyed by connection so two devices of one person stay apart. A prompt, a detach, losing
sight of the session or a disconnect sends the others an empty draft, and `attach` sends the open
ones. It is `shared` in `OWN_RULES`, like prompting. Clients show at most three, the end kept.
**Why:** people in one session want to see each other's prompt as it is written, and a draft is
gone the moment it is sent, so it is not an event. `DRAFT_MAX` (2000) bounds each push, since
every keystroke fans out to everyone attached and a line shows only the end. **Rules out:** a
shared prompt box, since each person still sends their own prompt.
