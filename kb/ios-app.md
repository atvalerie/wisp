---
anchors: [ios/Package.swift, ios/xtool.yml, ios/Info.plist, ios/Sources/Wisp/Kit/Noise.swift, ios/Interop/core.ts]
date: 2026-12-27
---
# The iPhone app is SwiftUI built with xtool, and ports the client's wire code to CryptoKit

`ios/` is a native client. `Sources/Wisp/Kit` ports the Noise channel, tickets, dialling and the
transcript fold from `src/`, so the two must change together. It has no package dependencies.
`ios/Interop` builds the same Kit on Linux against swift-crypto and runs it against a fake core
(`bun ios/Interop/core.ts`). App Transport Security is off so plain `ws://` LAN addresses dial,
since Noise carries the security. The device key is in the Keychain.
**Why:** the owner wants an app on the phone, and xtool builds and installs one from Linux with
no Mac. **Rules out:** a bundled webview, which the project never ships.
