---
anchors: [src/core/claude.ts#claudeDriver, src/core/claude.ts#Steerable]
date: 2026-12-23
---
# Claude Code tells which given prompts a turn took only in its result

A prompt given mid-turn is a `user` message on stdin with `priority: "next"` and a uuid. Claude Code
folds it in between tool rounds, but in a typed turn only the result's `user_message_uuids` names
it. So the driver says it was taken at the first request after a tool round that ended. One the
turn did not take runs next in Claude Code as a turn of its own, so after a completed result the
turn goes on, its usage summed, waiting 5 s at most. A cancel uses `interrupt({cancelQueued})` and
gives back what it dropped, and `withdraw` is `cancelAsyncMessage(uuid)`. Both are in sdk.mjs
0.3.354 but not in its types. **Why:** wisp's turn must end once, after all Claude Code runs.
**Unconfirmed** without a real run: that the fold lands right after the round we saw.
