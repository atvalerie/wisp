---
anchors: [src/core/codex-modes.ts#policyOf, src/core/codex-modes.ts#modeOf]
date: 2026-12-22
---
# wisp's permission modes are a sandbox and a rule for asking in Codex

Both agents have the same mode ids, so a default, a remembered choice and a `like` session work for
either. default is a read-only sandbox that asks, acceptEdits and auto write in the folder, auto with Codex's
own reviewer in place of the person, dontAsk is read-only and never asks, bypassPermissions has no sandbox,
and plan is read-only with Codex's plan mode. With none chosen the person's own Codex config
stands and `modeOf` names it. The exception is full access without `[core] yolo`: it runs as acceptEdits.
Each turn carries the policy, since Codex keeps the last one. Folders added with /add-dir are
writable roots, beside those of the person's own `sandbox_workspace_write`.
**Why:** a mode should mean the same whichever agent runs.
**Rules out:** showing Codex's sandbox and approval settings as two pickers of their own.
