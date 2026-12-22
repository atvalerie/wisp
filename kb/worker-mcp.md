---
anchors: [src/worker/mcp-config.ts#readServers, src/worker/mcp.ts#McpHub, src/worker/mcp.ts#McpConsent, src/core/workers.ts#mcpTools, src/core/claude-worker-mcp.ts#workerMcpServers, src/core/claude-worker.ts#workerDecision, src/tui/mcp-panel.ts#mcpRows]
date: 2026-12-22
---
# A computer's own MCP servers run there, for the sessions that run there

The wisp lending a folder reads `.mcp.json` in each folder it lends and `[mcp.NAME]` in its own
config.toml. It never reads `~/.claude.json` or `~/.claude/`. A folder's server stays off until
the person there turns it on (`worker_mcp`, answered only by that device's own worker), kept by
folder, name and definition hash. Servers start in their folder, stop with the worker, restart
once and get 30 s. Their tools go to the core with the offer and with `worker_tools`, capped as
`MCP_LIMITS` says. A session there gets `mcp__<server>__<tool>`, schemas as given, calls run as
`mcp_call`, asked as `run` is. The general-purpose subagent gets them too, and Explore and Plan
do not. New tools restart the agent at the next prompt. The owner's servers stay out.
`/mcp` at that computer lists them with source, state and tools, enter turns one on or off, and
the open panel asks again every 2 s. Where the core runs, see host-mcp.
A client elsewhere that lends nothing gets one line instead.
**Why:** a person's servers and their secrets belong on that person's computer.
**Rules out:** running them on the core's machine, and starting a cloned repo's server unasked.
