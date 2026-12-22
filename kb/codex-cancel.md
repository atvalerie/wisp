---
anchors: [src/core/codex.ts#codexDriver, src/core/codex-events.ts#CodexEvents.commands]
date: 2026-12-22
---
# A cancel also stops the commands Codex started in that turn

`turn/interrupt` ends the turn and leaves its shell commands running as background terminals: a
`sleep 97` was still there after it, in Codex 0.179.0. So after an interrupted turn wisp lists them and
ends those whose item began in that turn and has not ended. Codex may never say they ended, so their rows close as "Stopped" at once.
**Why:** a person who cancels expects the command to stop, as it does with Claude Code.
**Rules out:** `thread/backgroundTerminals/clean`, which ends a dev server of an earlier turn too.
