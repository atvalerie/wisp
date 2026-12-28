---
anchors: [ios/Sources/Wisp/Kit/SessionView.swift, ios/Sources/Wisp/UI/TranscriptList.swift, ios/Sources/Wisp/UI/Markdown.swift, ios/Sources/Wisp/UI/RootView.swift]
date: 2026-12-27
---
# The iPhone chat redraws at most 30 times a second and never scrolls itself

Streamed text waits up to 33 ms and lands in one go, and parsed Markdown is cached by its text.
The list keeps its place with `defaultScrollAnchor(for: .sizeChanges)`, bottom while the reader
is there and top otherwise, instead of `scrollTo` on each growth. Looping animations are scoped
to the one property they animate, and shadows belong to a shape, not a whole view. **Why:** each
is a known SwiftUI cause of stutter, and the app had all of them. A forced scroll fights lazy rows taking their
real heights. A looping `withAnimation` carries layout changes along. A view's shadow is drawn
offscreen every frame.
