---
anchors: [src/core/claude.ts#cacheTtl, src/core/idle-compact.ts#idleLead, src/core/driver.ts#DriverOutput]
date: 2026-12-25
---
# The cache's life is the backend's report, so Codex sessions never compact while idle

The Claude driver sends `cache_ttl` when a main-thread request's `usage.cache_creation` says which
cache it wrote: `ephemeral_1h_input_tokens` is an hour, `ephemeral_5m_input_tokens` five minutes.
Claude Code in wisp writes the 1-hour one (seen in its transcripts). A request that wrote nothing
leaves the last life known. The wait starts at the turn's end, a little after the last request.
The lead is a twelfth of the life, at least a minute and at most a fifth: 5 minutes of an hour, a
minute of five. It covers that gap and the start of the `/compact` request. **Rules out:** a fixed
hour, which would be wrong for a 5-minute cache. Codex's app-server (0.179.0) reports no cache life,
so its driver sends none and its sessions are left out. Guessing one is unmeasured, and OpenAI keeps
a cache for minutes, so a guess would compact after every short pause.
