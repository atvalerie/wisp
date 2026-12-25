---
anchors: [src/core/backends.ts#backends, src/core/session.ts#Session.nextProfile, src/core/gateway.ts#gatewayAccount, src/core/nexus.ts#nexusStatus]
date: 2026-12-25
---
# A gateway profile has no meters, is never switched to on a limit, and shows Nexus's account

Fireworks bills per token and has no 5-hour or 7-day windows, so `usage` answers nothing without
starting the agent. Switching on a limit never moves a turn onto a gateway profile, nor off one: that
would change who bills it without asking. The profile is unavailable while `nexus` is not on PATH or
`nexus status --json` says `auth.signedIn` false (an expired key reads the same), and its sign-in is
`nexus login` with the profile's `--home`. The account is `auth.email` with provider `fireworks`.
**Why:** no honest number exists to show. `creditStanding` in the status only says a plan limit was passed.
The status holds the email and account id: it is kept in memory only, and no note quotes it.
**Rules out:** reading Nexus's key store or `~/.nexus` files.
