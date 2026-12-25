---
anchors: [src/update/download.ts#updateDownload, src/update/download.ts#clearAside, src/update/cli.ts#howToUpdate]
date: 2026-12-25
---
# A built wisp with no checkout downloads the release's program and swaps it in

On Windows, and on Linux with no `wisp install` record, a built wisp following releases takes
`releases/download/v<version>/wisp.exe` (or `wisp`) from GitHub, writes it beside itself as
`.new`, and runs it with `version`, which must name that release. Then it swaps. Windows won't
write or delete a running program but lets it be renamed, so the old one becomes `.old-<ms>` and
the new one takes its name. Each start removes the set-aside ones nothing runs from anymore.
Elsewhere a rename over the old one is enough. Nothing restarts, as with the other ways.
**Why:** a downloaded program has no checkout to rebuild from. Only a program named `wisp` is
replaced, so a test run by bun can never overwrite bun. **Rules out:** a separate updater or
launcher program, which the rename makes unneeded.
