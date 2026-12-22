---
anchors: [src/tui/remember.ts#noteChoice, src/tui/remember.ts#startChoice, src/tui/remember.ts#loadRemembered, src/tui/link.ts#startLink, src/web/remember.ts#applyRemembered]
date: 2026-12-22
---
# A new session starts with the model, effort and mode last chosen there

`noteChoice` watches live `agent_model`, `agent_effort` and `agent_mode` events made by this person
on this device since the client started, and keeps them by core, computer and agent in
`$XDG_STATE_HOME/wisp/choices.json`. Yolo is passed over, so the mode before it stays, and
ultracode is never kept. Choosing the `[agent]` default forgets the value. The empty state shows
the kept values through `openAgent`, minus any a loaded list no longer offers (`startChoice`). When
the link creates a session it sends each kept value as its own `configure_agent`, so the core checks
it as any change and stores nothing new, and a refusal quietly leaves the default. The page keeps
its own in localStorage after each change the core took. **Why:** the owner re-picked auto mode in
every session. **Rules out:** a remembered yolo.
