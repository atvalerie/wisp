---
anchors: [src/core/codex-limits.ts#codexWindows, src/core/codex-probe.ts#codexUsage]
date: 2026-12-22
---
# Codex's limits are named by their length

Codex gives a primary and a secondary window with a length in minutes. 300 is `five_hour` and 10080
`seven_day`, the names Claude's have, so the same meters, reserves and allowances work for both. A limit
of one model adds its name. Some plans have one window of 30 days only, `thirty_day`. Codex can give a length a minute off, so 2 percent is allowed.
`account/rateLimits/read` answers between turns without a model request. An account with a key or
another provider has none, which is not an error.
**Why:** the clients draw windows by name, and "primary" says nothing to a person.
