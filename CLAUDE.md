# wisp

A harness for coding agents. One core owns sessions and agents, and clients attach to it. Several
agents per session and several people per core are what the design is for. Build them when their
turn comes, not before.

wisp runs coding agents, Claude Code and Codex. Interface text says "agent" wherever it is not
specific to one of them.

TypeScript on Bun. No Node. Run it with `bun src/main.ts`.

**`kb/` is required.** Every decision or non-obvious fact has an entry anchored to code. A change
that makes an entry untrue updates or retires it in the same commit. `bun kb check` must pass.
See "Knowledge base" below.

**Code is formatted and linted with Biome.** `bun run check` must pass. `bun run format` fixes
formatting.

## Rules

- **Never Electron, Tauri or any other bundled-webview shell.** The clients are a terminal UI, a
  web page served by wisp itself, and a native SwiftUI iPhone app in `ios/`.
- **Build what the current step uses.** No code, type, option or document for a later step.
  Ideas go in `kb/ideas.md` as one line each, nothing longer.
- **A file holds one thing.** Split a file when it holds two, not when it reaches a number. Past
  about 400 lines, look for the second thing.
- **Plain code.** One statement per line. No class hierarchies, no dependency without a reason
  written in its kb entry. Prefer Bun's built-ins.
- **The protocol is `src/protocol.ts`.** Core and clients share it and `src/build.ts` (the
  build id) and nothing else. A client never imports from `src/core`. The iPhone app mirrors the
  protocol in Swift, and `ios/Interop` checks it against a real core.
- **Commits carry no attribution trailers** (`Co-Authored-By` and the like), and pull requests no
  generated-by line.
- **A change a user would notice adds a line to `CHANGELOG.md`**, at the end of `## Unreleased`.
  `bun tools/release.ts` moves those lines under the next version (kb/versions.md).
- **Tests run with `bun run test`** and never call a real model. A real turn is run by hand
  (`WISP_REAL=1`), and only when asked.

## Writing

These hold for everything a person reads: interface text, messages, errors, kb entries, comments,
commit messages.

- No em dashes.
- No lists of three in a sentence for rhythm ("fast, simple and clean"). Say the one thing, or
  the things that are actually there.
- No semicolon joining two sentences. Write two sentences.
- No Unicode dots (`·`, `•`) as separators. Use spaces.
- No slogan sentences built as a noun phrase plus a trailing comma clause ("X that does Y,
  reachable from Z"). Write a plain subject-verb sentence.
- Interface text is a few words per panel. State replaces text instead of adding lines.

## Knowledge base

Code says what it does. `kb/` says why, in entries someone can look up from a line of code.

- **Comments:** a doc comment on an exported thing when it says more than the name and types, and
  a reason the code cannot show (a why, a trap, a protocol fact) in a line or two. Never history,
  never a paragraph: that is an entry.
- **An entry** is one file, `kb/<id>.md`, one decision or fact:

  ```markdown
  ---
  anchors: [src/core/log.ts#openLog, src/core/log.ts#Log.append]
  date: 2026-12-10
  ---
  # Sessions are one append-only JSON-lines file

  What it is, in a sentence or two. **Why:** the reason. **Rules out:** what was rejected
  and why, if anything was.
  ```

  - The title states the fact. The body gives the reason.
  - `anchors` name symbols (`file#name`, `file#Class.method`), never line numbers. A bare
    `file` anchors the whole file.
  - At most 15 lines, title included. One that needs more is two entries.
  - `date` is when the entry was last rewritten.
  - An entry that quotes interface text quotes the current text.
- **Lookup:** `bun kb why src/core/log.ts:42` prints the entries anchored to the symbol
  around that line, then the file's. `bun kb find <words>` searches entries.
- **No entry means nothing to explain:** the code is the whole story. So write one whenever
  a reader could reasonably ask "why not the obvious way?": a rejected alternative, a rule
  from outside (billing, a protocol, an OS), a bug that shaped the code, a number that was
  measured. If you had to dig for a reason that had no entry, write it before you move on.
- **`bun kb check`** fails on an anchor that no longer resolves. It runs in the tests, so a
  rename either carries its entries along or breaks the build.
- When a decision changes, rewrite its entry. Entries describe the code as it is. Git has
  the past.

## Look

**The look is a default, not the product.** Everything below is the owner's personal taste
(their desktop, Cinder, in `~/dotfiles`) and ships as the default theme. Other people will
change it, so colours, glyphs, layout and keys are read from the theme and settings, never
fixed in view code. A view that cannot be restyled without editing it is a bug.

The default:

- Colours come from named roles (`bg`, `surface`, `text`, `textDim`, `textMute`, `accent`,
  `accent2`, `success`, `warn`, `error`, `info`, `border`), never literals in view code.
  The default values are Cinder's (`~/dotfiles/theme/current.json`).
- The terminal UI never paints a background over the whole screen: the terminal is
  see-through and the desktop shows behind it.
- Square, flat, thin: `─ │ ━` rules, pills (text on a filled role colour) for state, no
  rounded box-drawing, no emoji.
- Separators are plain space (about three), or a thin `│` between groups. No em dashes, no
  middle dots, no bullets-as-decoration.
- "Active" is the accent colour plus an underline or a filled block, not a box around it.
- Three text weights only: `text`, `textDim` for secondary, `textMute` for the rest. One thing
  per view may be big or bold.
- Meters are ten cells of `━` filled and `─` empty, coloured by how much is left
  (`success`, `warn`, `error`), as in the owner's Claude status line.
- Images go through the kitty graphics protocol.
