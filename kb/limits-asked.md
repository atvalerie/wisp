---
anchors: [src/core/claude-usage.ts#claudeUsage, src/core/claude-usage.ts#usageWindows, src/core/limits.ts#coreLimits]
date: 2026-12-22
---
# Claude Code is asked for each account's limits, with its own sign-in

`claudeUsage` calls Claude Code's experimental `/usage` call with `skipBehaviors`, on the
profile's running process if there is one, else on one started with an input that never yields:
no prompt, no model request. It closes that process on success, error and the 10 s deadline. The
env rules are the driver's. wisp sees only percentages and reset times, never a credential, and
logs no answer. `five_hour`, `seven_day`, `seven_day_opus` and `seven_day_sonnet` keep the names a
turn's `rate_limit_event` uses. Other windows are left out. An answer saying plan limits do not
apply, or of a shape not known, gives nothing and is not an error. A missing call is logged
once and stops all asking. The asked answer is newer and whole, so it replaces the kept list,
while a later turn's report replaces only the windows it names and keeps the rest.
Codex's are in codex-limits, and the core asks whichever agent a profile is of.
**Why:** limits stay right after the owner used plain Claude Code outside wisp.
**Rules out:** reading Claude Code's files or tokens to compute usage.
