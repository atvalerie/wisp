---
anchors: [ios/Sources/Wisp/Model/Notifier.swift]
date: 2026-12-27
---
# The iPhone app notifies locally, from the listing it is sent

A session listing that turns `waiting`, or stops running without waiting, posts a local
notification, unless that session is on screen. **Why:** the core already sends every
`session` change to a connected client, so no Apple push service or developer account is
needed. **Limit:** iOS suspends an app soon after it leaves the screen, and the background task
it asks for buys about 30 seconds. After that nothing arrives until the app is opened. Apple
push would lift that, and needs a paid account and a core change.
