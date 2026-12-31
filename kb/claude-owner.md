---
anchors: [src/core/claude-owner.ts#profileOwner, src/core/claude-owner.ts#adoptTranscript, src/core/profiles.ts#carryConversation]
date: 2026-12-31
---
# Another account's transcript is handed over by rewriting its owner rows

Claude Code writes `session-owner` rows (`accountUuid`, `organizationUuid`) into a transcript.
`claude -p --resume` refuses one whose rows name another account ("This session was started with
another account"). Measured on 2.1.358: rewriting every row to the current account makes it resume.
So do `--allow-account-switch` and the interactive CLI's own question. The SDK's streamed runs
resumed without asking. The account comes from the owner rows of the profile's newest transcripts,
since the SDK reports no ids. **Why rewrite:** the file then resumes anywhere, `claude` by hand too.
**Rules out:** reading `~/.claude.json` for the ids. The flag stays the fallback for a profile with
no transcript yet. Thinking from another organization is Claude Code's to drop, and it does.
