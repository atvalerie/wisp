---
anchors: [src/worker/agents.ts#readAgents, src/worker/agents.ts#parseAgent, src/core/worker-agents.ts#workerAgentList, src/core/worker-agents.ts#customAgents, src/core/claude-worker.ts#workerAgents]
date: 2026-12-28
---
# A worker's own custom agents come with its offer

A worker reads its Claude Code agents, `~/.claude/agents` (or `CLAUDE_CONFIG_DIR`) and the
project's `.claude/agents`, the project's winning on a name, and sends them with `offer_worker`.
The core caps them (`AGENT_LIMITS`) and adds them to the `agents` option of that worker's sessions.
Each keeps its prompt with the worker prompt after it. Its `tools` map onto the worker's own tools
(Read to read, Bash to run) and its MCP tools, and the rest are dropped. With no `tools` it gets
them all. `OFF` stays disallowed. A guest's `model` is dropped: it would spend the owner's account
past the guest's caps. The built-in three keep their own definitions. **Why:** the agent runs on
the owner's computer, so it never saw the agents on the guest's. Re-joining sends edits.
