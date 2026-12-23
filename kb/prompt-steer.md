---
anchors: [src/core/session.ts#Session.handOver, src/core/session.ts#Session.taken, src/core/driver.ts#Driver, src/protocol.ts#EventBody]
date: 2026-12-23
---
# A prompt sent while a tool call runs goes into the running turn

While the working agent has one of its own tool calls open and asks nobody, the session hands its
queued prompts, in order, to `Driver.steer`. The driver emits `steered` when the agent took one,
and the session records `prompt_taken` there, so the transcript shows it between that call and
what came after. `unsteered` puts it back to wait for the turn's end. A guest's prompt or a command
waits for the end, and holds back what came after it. `unqueue` of a handed prompt asks `withdraw`.
**Why:** Claude Code's own client gives a message typed while the agent works to the model after
the current tool call, and people expect the same here.
**Rules out:** handing a prompt over at once, which could not be taken back while the model writes,
and a backend without a way to add input keeps the end-of-turn queue as before.
