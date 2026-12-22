---
anchors: [src/core/codex-link.ts#openLink, src/core/codex.ts#codexDriver, src/core/codex-env.ts#codexEnv, src/codex-program.ts#codexProgram]
date: 2026-12-22
---
# Codex is run through its own app-server, one process per agent

The driver starts the installed `codex app-server` and speaks its protocol: JSON-RPC lines without
`jsonrpc`, requests in both directions. The types in `codex-types.ts` are the parts used, checked
against `codex app-server generate-ts` of 0.179.0. One thread is the conversation, its id is what
resumes it. `OPENAI_API_KEY` and `CODEX_API_KEY` are taken out as Claude's key is
(kb/api-key-removed.md). wisp never signs in and never opens `auth.json`: signed out, the turn fails
with `codex login` to run. An answer to a method this Codex does not know is not an error of the turn.
**Why:** it is what Codex's own editor extension uses, with streaming, approvals, plan mode, questions
and accounts, and it runs the person's unmodified Codex on their own sign-in.
**Rules out:** `codex exec --json`, which cannot ask, the TypeScript SDK, which wraps it, and a
Codex bundled with wisp.
