---
anchors: [src/core/profiles.ts#carryConversation, src/core/codex-carry.ts#carryThread]
date: 2026-12-22
---
# Moving to another profile copies the one conversation, or starts fresh and says so

Claude Code resumes only a transcript in its own config folder. Between turns, `configure_agent
{profile}` stops the agent's process and copies `projects/<project>/<id>.jsonl` and the folder
`<id>` beside it, if any, to the same place in the new folder. Nothing else is read or written.
For Codex it is the one `sessions/<day>/rollout-*-<id>.jsonl`.
When that fails, the next turn starts a new Claude session and `agent_fresh` says why.
**Why:** that is all resume reads for one conversation. A copy keeps the old folder whole.
A Claude transcript is handed to the new folder's account (kb/claude-owner.md). Codex is
unverified across two signed-in accounts.
**Rules out:** linking or moving folders, copying settings, history or sign-in files.
