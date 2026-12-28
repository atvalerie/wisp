---
anchors: [src/core/claude-mcp.ts#askMcp, src/core/claude-mcp.ts#probeMcp, src/core/handler.ts#coreMcp, src/tui/mcp-panel.ts#openCoreMcp, src/tui/mcp-panel.ts#coreMcpRows]
date: 2026-12-26
---
# On the core's machine /mcp shows Claude Code's own servers

Sessions there load what Claude Code is set up with, so `core_mcp` asks it: the open session's process,
or one started in the folder only to ask, which waits up to 10 s for its servers and ends. Neither
runs a model turn. Enter turns one on or off through Claude Code, which keeps the choice for that
folder. One that needs a sign-in, a new one and a removal are left to `claude`. Only the owner's
own devices may ask (kb/owner-devices.md), the web page's /mcp too. The panel asks again only while a server starts, since asking without a
session starts every server.
A Codex session's panel shows Codex's (kb/codex-mcp.md).
**Why:** a notice that Claude Code has its own setup read as /mcp being broken.
**Rules out:** reading `~/.claude.json`, which holds the servers' secrets.
