---
anchors: [src/core/codex.ts#codexDriver]
date: 2026-12-22
---
# wisp asks whether to carry out Codex's plan, inside the same turn

Codex's plan mode ends its turn with a `plan` item and leaves the rest to its client. The driver
shows it as `ExitPlanMode` with the plan, as Claude Code does (kb/plan-mode-exit.md). Allow returns to
the mode before plan and starts Codex's next turn at once, inside the session's turn. Reject ends the turn
in plan mode. Codex keeps a collaboration mode for later turns, so `default` is sent by name after a plan.
**Why:** one gesture for a plan, whichever agent made it.
