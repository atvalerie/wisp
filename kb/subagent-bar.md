---
anchors: [src/tui/views/subagent.ts#subagentSummary, src/tui/views/subagent.ts#subagentHead, src/tui/views/subagent.ts#summaryGroups, src/core/claude.ts#claudeDriver, src/core/session.ts#Session.fromDriver]
date: 2026-12-25
---
# A subagent's summary row is built from what the backend reports while it runs

Open in the side pane or a web fold, a subagent gets one row: its model, the context its last request
filled, its tool calls and its time. The core gets `task_progress` from Claude Code and passes it on as
`subagent_progress`, at most once a second, and its context as `subagent_context` from its own assistant
messages, with its model and that model's window once `modelUsage` names it. Neither is logged:
`fromDriver` gives them to subscribers only, so a client that attaches later watches the row fill rather
than replay it. Its model is the exception: `subagent_model` is logged once it is known, since a
late client had none, and the heading shows it beside the kind. `subagentSummary` tries seven shapes and keeps the first that fits the pane: a narrow one
gives up the seconds, then shortens the meter, then the calls, then the window half, then the label.
**Why:** a person reading one subagent had to count its tools in its stream.
**Rules out:** asking Claude Code for a subagent's own context window, which it reports only per turn.
