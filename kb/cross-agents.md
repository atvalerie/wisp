---
anchors: [src/core/cross-agents.ts#CrossAgents, src/core/cross-agents.ts#CrossAround, src/core/agent-tools.ts#agentTools, src/core/agent-tools.ts#agentGuard, src/core/session.ts#Session.othersOf]
date: 2026-12-27
---
# An agent can have the other agent do a task as its subagent

`ask_agent` runs Codex for Claude, Claude for Codex, or any gateway profile (kb/nexus-gateway.md), whose
models are another provider's even on the same program, in the session's folder. From a gateway
session it also runs the program's own accounts, and `claude` picks one of those first.
It is another driver whose events carry a `subagent`, so its work, questions and end show as any subagent's.
Its row is named for its program, or for a gateway's account. Its model comes as `subagent_model`, sent after `subagent_started`.
Its mode is the asking agent's, or dontAsk under plan. The result ends with an id that `continue`
takes while the session is open. It asks the person first in every mode but yolo, and dontAsk refuses it.
It gets no wisp tools for files, threads or agents, so it cannot ask back. Subagents, and guests or limited devices, cannot use it.
Its tokens are in its `subagent_ended` only. /usage counts them nowhere, since that
is kept per turn of the session's own account.
**Why:** the owner wants each agent to use the other.
**Rules out:** a thread, which nobody waits for, and running `codex exec` or `claude -p` in a shell,
where no question or work would be seen.
