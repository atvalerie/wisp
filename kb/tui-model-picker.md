---
anchors: [src/web/sheets.ts#sheetFor, src/tui/backend.ts#Backend, src/tui/pickers.ts#runPicker, src/tui/pickers.ts#modelRows, src/tui/panel.ts#shownRows]
date: 2026-12-21
---
# The pickers read `agent_options` and write `configure_agent`, current values from the agent's events

The model picker opens from `/model`, its key or the model pill. Effort sits in the title row
as the selected model's `efforts` with `default` (sent as `null`) first, and left and right
change it, so one enter sends model and effort together. Rows come in three groups, each in the
core's order: the main models, then `program` ones, then a dim `older` heading
(`[theme.strings].olderModels`) the selection steps over and the remaining `overflow` ones. The
web's model sheet keeps that order with the badge in the detail and no heading. The current row has `AgentView.model` as its id. Only when none has, `resolved` finds it. The pill
names the chosen model from any loaded list. **Why:** the core keeps the chosen id, so matching
it needs no guess. Mythos is Fable under a program, not an old model.
**Rules out:** hiding older ids behind the filter (the owner could not find Mythos).
