---
anchors: [ios/Sources/Wisp/Kit/EventCache.swift, ios/Sources/Wisp/Kit/SessionView.swift, ios/Sources/Wisp/Kit/CoreLink.swift]
date: 2026-12-27
---
# The iPhone keeps each session's events on disk, and asks for an outline only when it has none

Every event the app folds is appended to a file per session. Opening one folds the file off the
main thread and attaches from the seq after it. A session with nothing stored attaches with an
outline (kb/attach-outline.md), and an outlined session is not stored, since the store holds a
whole log from seq 0. Its "earlier turns" row replays the session whole once, which is stored.
**Why:** a phone opens the same sessions again and again, and the cache makes that instant.
**Rules out:** storing outlined events, whose gaps a later attach could never fill.
