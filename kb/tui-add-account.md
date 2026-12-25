---
anchors: [src/tui/views/settings-account.ts#accountRows, src/tui/signin.ts#launchEnv, src/tui/signin.ts#signInPlan, src/tui/signin.ts#gatewaySignInPlan, src/tui/views/settings-account.ts#addKind, src/tui/app.ts#runApp]
date: 2026-12-25
---
# Adding an account names it in place, writes a `[profiles]` table, then runs the agent's sign-in

"add a Claude account" asks for a name (letters, digits, dashes) and writes `[profiles.<name>] dir =
"~/.claude-<name>"`. "add a Codex account" writes `agent = "codex"`, and `dir = "~/.codex-<name>"` from
the second one on, so the first is the Codex signed in already. Codex signs in with `codex login`. "add Claude on Nexus" and "add Codex on Nexus" write `gateway = "nexus"`,
the core makes the folder, and the offer runs `nexus login`. Else it offers Claude Code there: wisp gives back the terminal, runs the
unchanged `claude` in the foreground with only `CLAUDE_CONFIG_DIR` set, the owner runs `/login`
and exits, and wisp takes the screen back and asks `refresh_profile`. Any profile not signed in
offers the same with `s`, and a gateway profile runs the `signIn` the core gives, as `nexus login`. `r` renames a label, `d` removes the table after y. The variables
stripped repeat the core's list (kb nested-session-env), and a test compares the two. Unless the
core's absolute config path exists and is this UI's file, or without `claude`, the command shows.
**Why:** the owner asked how to add an account. The sign-in is the agent's own, untouched.
**Rules out:** pipes or reading its output, opening or removing the folder, and creating it, except
Codex's: `codex login` refuses a `CODEX_HOME` that is not there.
