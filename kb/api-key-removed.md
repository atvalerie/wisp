---
anchors: [src/core/claude.ts#claudeDriver, src/main.ts#core, src/core/codex-env.ts#codexEnv]
date: 2026-12-22
---
# ANTHROPIC_API_KEY is removed unless --keep-api-key

An `ANTHROPIC_API_KEY` in the environment overrides the plan sign-in and bills the API. The
driver passes the SDK `env: { ...process.env }` minus that key. `wisp core --keep-api-key` keeps it.
`OPENAI_API_KEY` and `CODEX_API_KEY` are kept from Codex in the same way.
**Why:** a key exported for some other tool would silently turn plan usage into API charges.
SDK fact (sdk.d.ts, `Options.env`): when set, it *replaces* the child's environment, not merges,
so the copy of `process.env` is needed for PATH, HOME and the rest.
