---
anchors: [src/core/claude.ts#claudeDriver]
date: 2026-12-25
---
# Context use comes from the last request, the rest from Claude Code's own count

During a turn the driver records `agent_context` at each main-thread `message_start` and again at
its assistant message, once the window is known. At `init` it asks `getContextUsage` for the window
(`rawMaxTokens`) if none is known, so a fresh process shows context before its first turn ends. `usedTokens` is input + cache read + cache write +
output of that one request. Subagent requests (parent set) are left out, and the session drops a
repeat. After each turn it records it again, and `windowTokens` is `result.modelUsage[<that
model>].contextWindow`. Then it asks `getContextUsage({ detail: "summary" })`, which answers
locally in a few ms with no request to the API. That gives `compactAt` (`autoCompactThreshold`
when `isAutoCompactEnabled`), and `totalTokens` as the size when no request measured it, as after
`/compact` (seen: 21763 there). The agent turns `ready` after that answer, or 2 s at most.
**Why:** the threshold is only known to Claude Code. Seen on one session: 967000 before a turn and
in a resumed process, 367000 after a turn with a subagent in another. wisp shows what it says.
**Rules out:** computing the threshold from the window, or reading the settings files.
