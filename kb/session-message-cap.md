---
anchors: [src/core/session-messages.ts#sessionMessages, src/core/session.ts#Session.letThrough, src/core/session.ts#Session.runQueue, src/core/config.ts#MESSAGE_CAP, src/core/config.ts#messageCapProblem]
date: 2026-12-25
---
# Past `[agent] messageCap` messages between two sessions wait for a person

Each pair of sessions counts the messages between them since a person last prompted either, 6 by
default. One past the cap is queued `held` in the receiver, shown dim, and starts nothing. A
person's prompt in either session, or `run_queue` there (alt+r, or "let through" on the web), lets
the pair's held messages go and starts the count again. The count is in memory, so a restarted
core starts it again too, but what is held stays held in the log. **Why:** two agents answering
each other would spend the account without end. Counting by pair, not by session, lets one session
talk to several without starving any, and still bounds a loop between them.
**Rules out:** refusing past the cap, which would lose the message, and a timer, which spends the
same tokens later.
