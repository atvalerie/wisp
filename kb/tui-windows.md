---
anchors: [src/tui/platform.ts#endSignals, src/tui/platform.ts#canSuspend, src/tui/settings.ts#configPath, src/tui/clipboard.ts#windowsPicture]
date: 2026-12-22
---
# wisp ui on Windows keeps to what a console has

The settings file is `config.toml` in the client folder, `%APPDATA%\wisp`, and the core reads the
same one. What opens is in tui-first-run, the core itself in windows-core. The UI ends on SIGINT, SIGBREAK and SIGHUP, and ctrl+z says it
cannot set wisp aside. Resize comes from the stdout `resize` event everywhere. A picture paste
runs Windows PowerShell, `Get-Clipboard -Format Image` saved to a temporary PNG then deleted,
under the same limits. pwsh lacks that format. wl-paste, xclip and the file owner check are not
used there, and magick only when found on PATH. Copy is OSC 52 as elsewhere.
**Why:** a friend on Windows runs wisp in Windows Terminal.
