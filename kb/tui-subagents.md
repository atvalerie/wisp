---
anchors: [src/tui/views/subagent.ts#subagentRows, src/tui/views/transcript.ts#itemsRows, src/tui/input.ts#handle, src/tui/views/status.ts]
date: 2026-12-25
---
# A subagent is one block where its Agent call was, collapsed to a few lines

The heading has a spinner while it works, its description, kind, model and state (working, working
in the background, waiting for you, done, failed or stopped or lost with the reason), then tokens,
tool calls and duration once ended. Collapsed it shows `[layout] subagentLines` (3) rows:
its current activity while it works, the start of its summary when done. Open, it adds what it was
asked and its last few steps, never its whole stream: that is read in the side pane (`tui-side-pane`).
`alt+g` opens or closes every block, `[layout] subagentsOpen` sets the default, and a click on one
opens it in the side pane. A question from inside stands at the top of the turn, says which subagent
asks, and is answered as any other. The `subagents` bar segment counts the running ones.
**Why:** several at once must not push the transcript around. **Rules out:** subagent output at the bottom.
