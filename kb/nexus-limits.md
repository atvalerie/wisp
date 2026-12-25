---
anchors: [src/core/nexus-usage.ts#nexusUsage, src/core/nexus-usage.ts#windows, src/core/gateway.ts#gatewayUsage, src/core/session.ts#Session.nextProfile, src/core/gateway.ts#gatewayAccount]
date: 2026-12-25
---
# A gateway profile's meters are its Nexus pass, read by the core with the key Nexus exports

The core runs `nexus [--home H] key export --stored-only`, then asks Fireworks `verifyApiKey` (the
account and email are its headers), `accounts/{a}/users?filter=email=...` and `{user}/nexusPlanUsage`.
`rollingWindow` is `five_hour` and `monthly` is `pass`. Their `usedPercent` is already in percent.
The key, email and account id stay in memory, and a 401 fetches the key again once. The profile is
unavailable while `nexus` is missing or `nexus status --json` says `auth.signedIn` false, and its
sign-in is `nexus login`. **Why:** `nexus` has no command that prints the plan, and the Nexus app
reads these same endpoints (lib/fireworks/credit-standing.mjs). Switching on a limit still never
moves a turn onto or off a gateway profile, since that changes who bills it without asking.
**Rules out:** reading `~/.nexus` files or the keychain directly.
