---
anchors: [src/core/stream-rate.ts#StreamRate, src/core/claude.ts#claudeDriver, src/core/codex-events.ts#CodexEvents, src/tui/views/parts.ts#speed]
date: 2026-12-25
---
# Tokens a second is a request's output tokens over the time they streamed

Each main-agent request counts from its first streamed delta to its last, and its output tokens
less the first, which arrived at the start. A turn adds its requests: `Usage.streamed` is tokens and
milliseconds, shown as `142 tok/s` on the turn's end line. Claude's count is `message_delta`'s
`output_tokens`, its deltas text, thinking and tool input. Codex's is each `tokenUsage` update's
`last.outputTokens`, less hidden reasoning, and a response that called a tool is left out, since
its arguments never stream. Spans under 250 ms or 16 tokens are dropped as network chunking.
**Why:** the owner wants the model's real speed. **Rules out:** output over the turn's time, which
counts the wait for the first token, tools and the person, and counting characters or deltas.
Subagents run beside the main agent and are not counted.
