# wisp for iPhone

A native SwiftUI client for a wisp core. It pairs the way the web page does (a ticket, its QR
code, or a code to compare), then talks to the core over the same Noise channel, directly on the
local network or through the relay. It builds on Linux with [xtool](https://xtool.sh).

Needs iOS 18 or later.

## Build

```sh
cd ios
xtool dev build          # writes xtool/Wisp.app, unsigned
xtool dev build --ipa    # an .ipa instead
```

The Darwin SDK must be installed once (`xtool sdk status` says so). If it isn't, `xtool setup`
asks for Xcode.xip.

## Install on the phone

1. Sign in once with `xtool auth login`. A free Apple ID works. Its apps expire after seven days,
   so run step 4 again then.
2. Plug the iPhone in by USB, unlock it, and tap Trust. On Linux `usbmuxd` must be running.
   `xtool devices` should list it.
3. On the phone, turn on Settings > Privacy & Security > Developer Mode and restart when asked.
4. `cd ios && xtool dev run --usb` builds, signs, installs and opens it.
5. The first launch from a free account may say the developer isn't trusted. Allow it under
   Settings > General > VPN & Device Management.

Then run `wisp invite` on the computer and scan the code, or paste the `wisp1:` ticket.

## Check it against a core

`Interop/` builds the app's `Sources/Wisp/Kit` on Linux, against swift-crypto in place of
CryptoKit, and runs it against a throwaway core (the test suite's fake agent, temp folders, no
relay). It checks the Noise vectors, ticket pairing, a pinned reconnect, a streamed turn, a
permission answer, reopening from the event cache, and code pairing.

```sh
cd ios/Interop && swift build && cd ../..
bun ios/Interop/core.ts > /tmp/core.json &
ios/Interop/.build/debug/interop "$(head -1 /tmp/core.json)"
kill %1
```

Linux Foundation's URLSession has no WebSocket client, so the check carries frames over a TCP
bridge in `core.ts`. Everything above the socket is the app's own code. The app's socket,
`URLSessionSocket`, only runs on the phone.

## Layout

- `Sources/Wisp/Kit`: no UI. JSON, Noise, tickets, the channel, request and reply, the
  transcript fold (a port of `src/client/transcript.ts`), the event cache and the core link.
- `Sources/Wisp/Model`: the app's state, the Keychain key.
- `Sources/Wisp/UI`: the screens.
- `Sources/Wisp/App/Theme.swift`: every colour, as named roles with a light and a dark value.
- `DESIGN.md`: why it looks and behaves as it does.
