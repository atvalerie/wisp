---
anchors: [ios/Sources/Wisp/UI/TranscriptList.swift]
date: 2026-12-28
---
# The iPhone transcript is a plain VStack, pinned to the bottom by its scroll anchor

The list keeps its place with `defaultScrollAnchor(for: .sizeChanges)`, bottom while the reader
is there and top otherwise. It scrolls itself only when a new prompt arrives. "At the bottom" is
the content height against `visibleRect.maxY`. **Why:** with a `LazyVStack` the app opened short
of the bottom, kept the newest button up at the bottom, and was left past the end of the content
after the keyboard closed or a prompt was sent. A lazy stack guesses the heights of rows it hasn't
drawn and the bottom moves as the guesses are corrected. The outline attach keeps the turns drawn
to the newest 512 KB until the earlier ones are asked for, so drawing them all is affordable.
**Rules out:** an upside-down list, which moves the composer's inset to the top and flips menus.
