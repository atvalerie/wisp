---
anchors: [src/core/claude.ts#claudeDriver, src/core/claude.ts#loginMessage, src/core/codex.ts#codexDriver]
date: 2026-12-22
---
# wisp never signs in to an agent

wisp runs the person's unmodified Claude Code through the Agent SDK on their own sign-in. It
offers no login, and never reads, stores or passes on Claude credentials or tokens. When an
assistant message carries `error: "authentication_failed"` (`SDKAssistantMessageError`), the
turn ends `failed` and the agent goes `needs_login` with `loginMessage`, which tells the person to run
`claude` (with the profile's `CLAUDE_CONFIG_DIR`) and `/login` themselves. The process is closed so the next prompt starts fresh.
Codex is the same: `codex login` is the person's to run, and `auth.json` is never opened.
**Why:** a rule from outside, set by the owner: sign-in is the person's business with Claude
Code, and a harness that touches credentials becomes something that must be trusted with them.
