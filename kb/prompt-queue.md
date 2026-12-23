---
anchors: [src/core/session.ts#Session.send, src/core/session.ts#Session.runQueue]
date: 2026-12-23
---
# Prompts sent during a turn wait in the core's queue

`prompt` during a turn records `prompt_queued` and replies `queued`. An open question does not
change that. A prompt the agent takes mid-turn leaves the queue by `prompt_taken`
(kb/prompt-steer.md). When a turn ends `completed`, the oldest queued prompt of any agent starts as a `prompt` event
carrying its `queued` id and its sender. Any other end (cancelled, failed, refused, max_tokens,
or a core restart) holds the queue. The rule that releases it: `run_queue`, or a new prompt,
which starts at once and lets the queue follow when it completes. `unqueue` takes one back.
**Why:** the log must say exactly which prompt ran when, and a prompt that never ran must not read as sent.
**Rules out:** refusing prompts with `turn_running`, and a queue kept only in memory.
