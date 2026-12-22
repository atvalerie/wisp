---
anchors: [src/tui/effort.ts#effortRows, src/tui/effort.ts#chooseEffort, src/core/claude.ts#claudeDriver, src/core/session.ts#Session, src/web/sheets.ts#onWorker]
date: 2026-12-22
---
# /effort picks a level the model has, and ultracode is a switch beside the levels

The rows are `default` and the model's `supportedEffortLevels`, each with a few words. Ultracode
is Claude Code's `settings.ultracode`, its standing workflows, not a level. It goes as the `settings`
option at start and through `applyFlagSettings` after. A new level sent alone turns it off in
Claude Code, so a level change while it is on sends both keys. The session's log keeps it
(`agent_ultracode`), it is off by default, and no config default or `like` session turns it on.
The model pill reads "ultracode" while on. A session on another computer runs wisp's tools without
the Workflow tool it needs, so the row is hidden there and the core refuses it, as in a
Codex session. Codex's levels come from its own model list.
**Why:** it spends much more of the plan, so only a person's choice turns it on, per session.
**Rules out:** a config default for ultracode, and offering it where it cannot run.
