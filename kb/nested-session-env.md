---
anchors: [src/core/claude.ts#NESTED, src/core/claude.ts#claudeDriver, src/codex-program.ts#CODEX_NESTED]
date: 2026-12-22
---
# A core started inside Claude Code drops the parent session's variables

`NESTED` lists what Claude Code 2.1.354 sets for its own children. Found by comparing `env`
under its Bash tool with a clean login shell: `CLAUDECODE`, `CLAUDE_CODE_ENTRYPOINT=cli`,
`CLAUDE_CODE_SESSION_ID`, `CLAUDE_CODE_CHILD_SESSION`, `CLAUDE_CODE_CHILD_NOTES_DIR`,
`CLAUDE_CODE_SESSION_ATTENDED`, `CLAUDE_CODE_STARTER_READS_FOLDER_SETTINGS`,
`CLAUDE_CODE_EXECPATH`, `CLAUDE_CODE_MESSAGING_SOCKET`/`_TOKEN` (the parent's socket and its
secret), `CLAUDE_PID`, `CLAUDE_EFFORT` (sdk.d.ts: "exposed to hook commands and Bash") and
`AI_AGENT`, plus `CLAUDE_AGENT_SDK_VERSION` when the SDK ran the parent. All describe the parent,
so the driver removes them. The SDK then sets its own version and `CLAUDE_CODE_ENTRYPOINT=sdk-ts`,
which it does only when they are unset (`sdk.mjs`).
**Kept:** everything else, user configuration (`CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_USE_BEDROCK`,
…) included, `CLAUDE_CODE_PERSONS_COREDUMP_FILTER` (by its name the person's value, not the parent's)
and `GIT_EDITOR` (Claude Code sets it to `true`, but a person may set it too).
`CODEX_NESTED` is Codex's list, and each agent loses both. A new version may add variables: compare `env` again when one appears.
