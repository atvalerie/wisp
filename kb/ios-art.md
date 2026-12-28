---
anchors: [tools/ios-art.ts, ios/Sources/Wisp/UI/WispArt.swift, ios/Sources/Wisp/UI/WispMark.swift]
date: 2026-12-27
---
# The iPhone app's icon and mark are generated from assets/

`bun tools/ios-art.ts` renders `ios/Resources/AppIcon.png` from `assets/wisp-icon.svg` at 1024,
without the rounded corners because iOS masks its own. It also writes the outline and dots of
`assets/wisp.svg` into `WispArt.swift`, which `WispMark` fills in the accent. **Why:** one piece
of art for every client, as kb/web-icons.md does for the page. SwiftUI draws no SVG without an
asset catalog, and xtool takes a single PNG for the icon. Run the tool again after the art
changes.
