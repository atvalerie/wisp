---
anchors: [src/core/session-agent.ts#trackAgent, src/core/shared-session.ts#isCommand, src/core/session.ts#Session.catchUpThenPrompt]
date: 2026-12-22
---
# What an agent missed counts as heard only once its model answers

`told` is the last prompt sent with the other's turns in front. `heard` follows it when the model says or
does something, or the turn completes. Both come from the log, so a core restart keeps them.
A `plain` message is the program's own, such as "not signed in", and moves nothing.
A `/command` has to start the text for the program to read it, so it goes alone and what was missed
waits for the next prompt.
A conversation that could not be kept (`agent_fresh`) forgets what it heard too.
A process that ran before the other's turns still has the old mode, so `behind` sets it again first.
**Why:** a failed sign-in would otherwise lose everything the other agent did.
