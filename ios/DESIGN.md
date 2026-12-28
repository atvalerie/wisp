# Design

The app borrows its shape from the Claude and ChatGPT iPhone apps, because that shape is what a
thumb already knows. The colours are wisp's own.

## Screens

- **Chat.** A slim header: the menu on the left, a new session on the right, and in the middle
  the agent and model ("Claude Opus 4.5") over the session's title. Tapping the middle opens the
  model sheet. Below it the transcript, and the composer floating over the bottom.
- **Drawer.** The chat slides right to show it, from the menu button or a swipe off the left
  edge. Search on top, then one section per folder, the folder with the newest activity first,
  five sessions each until "N more" is tapped. A dot says a session is working (accent, pulsing)
  or waiting for an answer (warn). The `+` on a folder starts a session there. The computer and
  its connection sit at the bottom and open settings.
- **Model sheet.** Account (when there's more than one), model, effort, mode, and usage: the
  context and each limit window as a thin bar coloured by what's left.
- **Pairing.** Scan, paste, or compare a code. The device name sits under it.

## Transcript

- Assistant text has no bubble: 17pt with room between lines, Markdown with headings, lists,
  quotes, tables, and code in its own card with a copy button.
- The prompt sits on the right in a soft bubble.
- Tool calls are 44pt rows: an SF Symbol for the tool, the core's title, a short result
  ("12 lines", "+4 −1") and a spinner while running. A run of calls with no text between shares
  one card. Four or more finished calls fold to one line ("Ran 3 commands, edited 2 files").
  A tap opens a call: the command and its output, the diff, the file read.
- Thinking is one quiet line, "Thinking" with a shimmer while it streams, then "Thought". A tap
  shows the text.
- Subagents get a row with their task, type, model and spend, and open to their own steps.
- While a turn runs a breathing spark says "Working 1m 12s". A finished long turn says how long
  it took. A failed one says why in the error colour.

## Questions

A permission waits in a card over the composer, edged in the accent: the tool's symbol, the
title, what it will run, then a full-width button per choice. Allow is filled, Reject is red
text. The agent's own questions page one at a time, options as rows with a description, a field
to answer in your own words, then Send or Skip. The phone gives a warning tap when one arrives.

## Opening fast

Every event the phone has seen is kept on disk per session. Opening a session folds those off
the main thread and draws them at once at the bottom, then asks the core only for what came after
(`attach` from the next seq). The last core and session are remembered, so a launch lands on the
conversation. A session the phone has never seen waits for the whole replay behind a spinner and
draws once, instead of scrolling through it.

## Motion and touch

Haptics: a medium tap on send, a light one on stop and on switching sessions, a selection tick on
drawer and picker changes, a warning when a question arrives. The transcript follows a streaming
answer only while you're at the bottom. Scroll up and it stops, and an arrow brings you back.
Each streaming message is its own observed object, so a delta redraws one row.

## Theme

`Theme.swift` holds every colour as a named role (`bg`, `surface`, `raised`, `text`, `textDim`,
`textMute`, `accent`, `accent2`, `success`, `warn`, `error`, `info`, `border`, `bubble`, `code`,
`shade`). Dark is Cinder from `src/tui/defaults.ts`. Light is a warm paper version of it. Views
never name a colour.
