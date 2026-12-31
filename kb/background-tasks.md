---
anchors: [src/core/claude.ts#claudeDriver, src/core/session.ts#Session.stopTask, src/client/background.ts, src/tui/background.ts, src/web/sheets.ts#backgroundSheet]
date: 2026-12-28
---
# Background work is listed from Claude Code's own list, in the session listing

Claude Code sends `background_tasks_changed` with every live background task each time the set
changes. The driver passes it on without the `ambient` ones, Claude Code's own watchers, which
its docs say to keep out of activity indicators. The session keeps the list per agent and puts it
in `SessionInfo.agents[].background`, so a client has it on connect. Nothing is logged. A process
that ends empties it. `stop_task` stops one that is listed, through the SDK's `stopTask`, with the
reach of `cancel`. The TUI shows `N in background` in the status line and the web page in its bar.
Both open a list, also `/workflows`, where a pick stops that task. A workflow's agents are listed
under it (kb/workflow-progress.md).
**Why:** a backgrounded command or subagent ran on unseen after its turn. **Rules out:** building
the list from `task_started` and `task_notification`, which Claude Code already folds into this one.
