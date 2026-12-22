---
anchors: [src/core/prompt-append.ts#promptAppend, src/core/claude.ts#claudeDriver]
date: 2026-12-22
---
# wisp appends one instruction to Claude Code's prompt, through its own flag

A collapsed subagent shows the start of its report, so the agent is told to ask each subagent
for a report that opens with one plain sentence. `[agent] subagentSummaries = false` turns it
off. It applies to new conversations: Claude Code records the prompt on the first request.
Measured on 2026-12-12 with one-word turns on the small model, prompt tokens in: no option
20780, `--append-system-prompt` 20866, `systemPrompt` preset `claude_code` 24048, preset with
`append` 24134. The instruction costs 86 tokens either way.
Codex gets it as `developerInstructions`, after the person's own.
**Rules out:** `systemPrompt: { type: "preset", preset: "claude_code", append }`. The preset is
about 3300 tokens longer than what Claude Code uses when wisp names none, so it would change
every session's prompt, not only add to it.
