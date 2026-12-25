---
anchors: [src/core/nexus.ts#keyExport, src/core/gateway-folder.ts#claudeSettings, src/core/gateway-folder.ts#codexConfig]
date: 2026-12-25
---
# The agent asks Nexus for the Fireworks key, so no file wisp writes holds it

Claude Code gets `apiKeyHelper = nexus [--home H] key export --stored-only` and sends what it prints
as `x-api-key` and `Authorization: Bearer`. Its settings env sets `ANTHROPIC_API_KEY` and
`ANTHROPIC_AUTH_TOKEN` to empty, since a key in the environment outranks the helper and would reach
Fireworks. Codex gets the same command as `gateway_oauth.credential_export`, delivered as
`x-fireworks-api-key: Bearer <key>`, with `requires_openai_auth = false`. Checked with Codex 0.179.0
on a fresh `CODEX_HOME`: `account/read` answers `requiresOpenaiAuth: false`, so no ChatGPT sign-in is asked.
**Why:** Nexus does both (lib/harnesses/claude/key-helper.mjs, codex/key-export.mjs) and the key
stays in the OS keychain. A browser key lasts 7 days and is fetched again after a 401.
**Rules out:** Nexus's ChatGPT-login mode with `requires_openai_auth = true`, which needs a Codex sign-in.
