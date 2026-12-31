---
anchors: [src/core/session-bundle.ts#exportBundle, src/core/session-bundle.ts#importBundle, src/core/session-bundle.ts#exportToClaude, src/client/carry.ts, src/tui/carry.ts, src/web/carry.ts]
date: 2026-12-31
---
# A session travels as one gzipped JSON-lines file

`wisp export` writes a head, every log event, the sidecar, each agent's conversation files (the
Claude transcript with its folder, or the Codex rollout) and the session's pictures, base64. Import
gives a new id, rewrites the folder, picture paths and profiles to this computer's, clears the pool,
and refuses a conversation already there rather than share one between two sessions. Notes,
settings and sign-ins stay behind. `--claude` puts the transcript in Claude Code's own folder.
`/export` and `/import` use files in the session's folder where the core runs, from the owner's
devices. **Why one file:** no dependency, and `/send` carries it. **Rules out:** uploads and
downloads, which a 4 MB line can't hold for a long session, and sessions on another computer.
