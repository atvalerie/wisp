---
anchors: [src/tui/keys-cli.ts#keysCommand, src/tui/keys-cli.ts#describe, src/tui/defaults.ts#DEFAULTS]
date: 2026-12-30
---
# `wisp keys` prints what each key press sends and what wisp reads it as

It sets the console up as the UI does (raw mode, then virtual terminal input on Windows) and
prints each chunk with ESC and control bytes spelled out, beside the chords `decode` reads.
**Why:** alt+r did nothing on a friend's Windows machine. `wisp keys` there showed alt+j arrive
as `ESC j` and alt+r arrive not at all: a program outside the terminal took it, most likely AMD
Radeon Software, whose overlay hotkey is Alt+R. So running the queue is also ctrl+r, and an
action that matters keeps a ctrl binding beside its alt one where one is free.
