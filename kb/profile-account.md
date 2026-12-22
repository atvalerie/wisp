---
anchors: [src/core/claude.ts#claudeAccount, src/core/server.ts#startCore, src/core/codex-probe.ts#codexAccount]
date: 2026-12-22
---
# A profile shows the account Claude Code reports, and it is never logged

`Profile.account` is `Query.accountInfo()` of a process running under that folder, else the
options probe's answer, else a probe started only to ask (seen: about 90 ms, no model turn, all
four fields present on a signed-in folder, none on a blank one). `subscriptionType` becomes `plan`.
`tokenSource` and `apiKeySource` are dropped. Not signed in means no `account`. The core keeps the
last answers in memory for the welcome, and asks afresh for `agent_options` and `core_info`.
A Codex profile's is `account/read`, asked of its process or of one started to ask.
**Why:** the owner wants to see which account a session uses. Claude Code knows, wisp only asks.
The email is private: it goes to clients on the local socket, and a failed probe is noted without
its error text. A test checks no log file and no note holds it.
**Rules out:** reading credential or `.claude.json` files, or storing the account anywhere.
