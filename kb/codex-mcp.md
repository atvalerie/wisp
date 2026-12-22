---
anchors: [src/core/codex-probe.ts#askCodexMcp, src/tui/mcp-panel.ts#openCoreMcp]
date: 2026-12-22
---
# /mcp in a Codex session turns servers on or off in the Codex config

The list is Codex's own (`mcpServerStatus/list`), plus those its config turns off, which it leaves
out. A change is `config/value/write` of `mcp_servers.<name>.enabled`, made by Codex in its own file at
the person's request, then a reload. It holds for every folder, unlike Claude Code's. Adding and
signing in are left to `codex mcp`.
**Why:** it is the only switch Codex has.
**Rules out:** wisp editing `config.toml` itself.
