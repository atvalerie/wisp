---
anchors: [src/core/claude.ts#claudeDriver, src/claude-program.ts#claudeProgram]
date: 2026-12-22
---
# The driver runs the installed `claude`, not the SDK's bundled one

The SDK ships its own native Claude Code (optional dependency
`@anthropic-ai/claude-agent-sdk-linux-x64`, version pinned in the package's `manifest.json`) and
uses it unless `Options.pathToClaudeCodeExecutable` is set. The driver sets it to the `claude` on
PATH and falls back to the bundled one only when there is none. On Windows npm's `claude.cmd` is
swapped for the `claude.exe` it starts, and `~\.local\bin` is tried too.
**Why:** the person's own updates apply. Checked by running a turn: the child process was
`~/.local/bin/claude --output-format stream-json --input-format stream-json
--permission-prompt-tool=stdio --include-partial-messages`. Sign-in lives in `~/.claude` and
would be shared either way.
