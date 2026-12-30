---
anchors: [src/tui/queue.ts#queueRows, src/tui/queue.ts#takeBack, src/tui/views/frame.ts#geometry]
date: 2026-12-25
---
# Queued prompts sit over the prompt box, and come back with up or a click

Enter during a turn sends: the core queues it. `AgentView.queue` shows as `textMute` rows between
the transcript and the prompt rule, oldest first, one line each, at most `[layout].queueMaxRows`.
Up in an empty box takes the newest back (`unqueue`, its text into the box). A click takes back
the row clicked, and its menu offers edit and remove. When no turn runs but the queue is not
empty, or a message from another session is held (kb/session-message-cap.md), a `warn` row says
it is held, and `runQueue` (alt+r or ctrl+r) or a click on it sends `run_queue`.
**Why:** a person keeps typing while the agent works, and must see what will run next.
**Rules out:** refusing prompts during a turn, and putting the queue in the transcript, where a
prompt that never ran would read as sent.
