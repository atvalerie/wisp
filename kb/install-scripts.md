---
anchors: [install.sh, install.ps1, src/install.ts#installCommand]
date: 2026-12-25
---
# install.sh and install.ps1 take the latest release's program and put it on the PATH

Each downloads `releases/latest/download/wisp` (or `wisp.exe`), runs it with `version`, and only
then moves it into place: `~/.local/bin` on Linux, `%LOCALAPPDATA%\Programs\wisp` on Windows.
`WISP_INSTALL_DIR` and `WISP_REPO` change either. Windows adds the folder to the user's PATH, and
a running `wisp.exe` is renamed aside as `/update` does (kb/update-download.md). Linux only says
how to add the folder, since most distributions have `~/.local/bin` on the PATH already and
editing someone's shell profile is theirs to do. An install from a script has no checkout, so
`/update` downloads releases there too.
**Why:** a downloaded program alone gave no PATH and no way in for people without Bun.
**Rules out:** a separate installer program, and Linux builds for other CPUs until one is made.
