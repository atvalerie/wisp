---
anchors: [src/core/claude-worker.ts#workerAgents]
date: 2026-12-28
---
# A worker session's subagents have the wisp tools only

The SDK's `AgentDefinition.tools` says a definition without `tools` "inherits all tools from
parent", and says nothing of the built-in types' own lists. `workerAgents` therefore defines
`general-purpose`, `Explore` and `Plan` under those names through the `agents` option, which takes
the place of the built-in definitions of the same name. general-purpose gets the six wisp tools,
Explore and Plan read, glob and grep. Each also gets `OFF` as `disallowedTools` and the worker
prompt. Another agent type the model names still meets `disallowedTools` and `guard`. Subagent
events and the transcript are those of any session.
**Why:** a built-in agent type with its own tool list must not bring Read or Bash back.
**Rules out:** subagents off in worker sessions, as the spike had them.
