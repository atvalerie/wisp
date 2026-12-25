---
anchors: [src/core/profiles.ts#readProfiles, src/core/claude.ts#claudeDriver]
date: 2026-12-25
---
# A profile is an agent's config folder, and wisp only names it

`[profiles.<name>] dir` (with `~` expanded) names a folder the owner signed into themselves with
`CLAUDE_CONFIG_DIR=<dir> claude`, or `CODEX_HOME=<dir> codex login` for one of Codex
(kb/profile-agent.md). The driver sets that variable in the agent's environment
and nothing else. `default` is built in and sets nothing. A missing folder makes the profile
unavailable, and a turn on it fails with that sign-in command. The choice is an `agent_profile`
event like the model, `[agent] profile` sets it for new sessions, and limits, catalog and the
options probe are kept per profile folder. A gateway profile names no folder: wisp writes one (kb/nexus-gateway.md).
**Why:** the documented way to run several accounts. Sign-in lives in `<dir>/.credentials.json` on
Linux (a Console sign-in without a key goes to `~/.config/anthropic`). wisp never opens either.
**Rules out:** a sign-in in wisp, creating a folder's sign-in, or reading any credential file.
