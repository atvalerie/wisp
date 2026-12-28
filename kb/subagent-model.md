---
anchors: [src/core/claude.ts#claudeDriver, src/core/session.ts#Session.configure, src/core/guest-limits.ts#capRefusal, src/tui/pickers.ts#subagentModelRows, src/web/sheets.ts#sheetFor]
date: 2026-12-28
---
# A subagent model is CLAUDE_CODE_SUBAGENT_MODEL, set at the process's start

Claude Code's subagents run on the main model unless a definition or the call names another, and
its Agent tool tells the model not to name a costlier one unasked. So an Opus 5 session's
subagents stayed on Opus 5. `/sub-model` sets `subagentModel`, logged as `agent_subagent_model`.
The driver starts Claude Code with `CLAUDE_CODE_SUBAGENT_MODEL` set to it, which Claude Code reads
once. A new choice closes the process, and the next prompt starts it again, resuming. The model
must be one Claude Code offers. A guest's model caps cover it as they cover the main model.
**Why:** a person picks what subagents spend, as they pick the main model. **Rules out:**
`ANTHROPIC_DEFAULT_OPUS_MODEL` and the like, which would change what `opus` means everywhere.
Codex refuses it: it has no such setting.
