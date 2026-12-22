---
anchors: [src/core/codex-tools.ts#toolSpec, src/core/codex-tools.ts#runTool, src/core/codex-asked.ts#codexAsked]
date: 2026-12-22
---
# wisp's own tools are dynamic tools of the Codex thread

The same tool definitions Claude gets go to `thread/start` as `dynamicTools`, and Codex calls them
back over the connection. Codex takes the list only when a thread starts, so a tool that appears
later, such as a new MCP server of a worker, reaches the next conversation and not this one. A tool
that is gone answers that it is. Codex does not check input, so `runTool` does.
**Why:** one definition for both agents, with no server or port to run.
**Rules out:** an MCP server of wisp's in the person's Codex config, which wisp never writes to for itself.
