---
anchors: [src/core/codex-items.ts#callsOf, src/core/codex-items.ts#resultsOf, src/core/codex-items.ts#plainCommand]
date: 2026-12-22
---
# Codex's items are recorded under Claude Code's tool names

A command is `Bash`, a web search `WebSearch`, a spawned agent `Agent`. A patch is one item for
several files and becomes one `Edit` or `Write` per file, each with its diff: the first keeps the
item's id, which the approval names, the rest add `:1`, `:2`. A command loses the `bash -lc` Codex
wraps it in, only when the quoting is read whole.
**Why:** titles, diffs, the changes list and both clients know these names, and a log reads alike
whichever agent wrote it.
**Rules out:** a second set of names for the clients to draw.
