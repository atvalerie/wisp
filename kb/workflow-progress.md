---
anchors: [src/core/claude-workflow.ts#foldWorkflow, src/core/claude.ts#claudeDriver, src/core/session.ts#withWorkflow, src/client/background.ts#workflowRows]
date: 2026-12-31
---
# A workflow's phases and agents come from fields the SDK's types leave out

Claude Code puts `workflow_progress` on a workflow's `task_progress`: its phases and every agent
with its state, tokens and last tool. A frame without it may carry `workflow_agent_tool_calls`,
counts by agent index. The SDK's `.d.ts` strips both, so `foldWorkflow` reads them untyped.
The session keeps the latest per task and hangs it on that task in `background`, so `/workflows`
(the background list) shows the agents under their phase. Whole lists are told at once, counts at
most once a second. Nothing is logged.
**Why:** a workflow ran for minutes as one line. **Rules out:** reading the run file under
`~/.claude/projects`, written by Claude Code for itself and not promised to anyone.
