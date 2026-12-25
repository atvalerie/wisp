---
anchors: [src/core/gateway.ts#placeGateways, src/core/profiles.ts#readGateway, src/core/gateway-folder.ts#writeGatewayFolder]
date: 2026-12-25
---
# A gateway profile is a folder wisp writes, so several Nexus profiles run at once

`[profiles.<name>] gateway = "nexus"` (with `agent`, `model` default `auto`, `home` for another Nexus
account) gets `<data>/gateways/<name>/` as its `CLAUDE_CONFIG_DIR` or `CODEX_HOME`. wisp writes it at
start and at each reload: settings.json for Claude Code, config.toml and a model catalog for Codex. A
file is rewritten only when it changed, and keys or tables the person or the agent added stay.
**Why:** Nexus is no agent of its own. Its CLI points Claude Code or Codex at Fireworks. The owner
wants several of those beside his own sign-ins, on different models and accounts.
**Rules out:** running `nexus claude on` or `nexus codex on`. They rewrite `~/.claude` or `~/.codex`
and keep one global state with backups in `~/.nexus`, so there is one routed setup per machine and
the person's own sign-in is changed under them.
