---
anchors: [src/tui/mentions.ts#mentionAt, src/tui/mentions.ts#syncMention, src/tui/mentions.ts#filesListed]
date: 2026-12-22
---
# `@` at a word start lists files under the prompt, the core's reply for the typed word only

The word around the cursor, cut at whitespace, is a mention when it starts with `@`, on any
line and mid-prompt. `me@x` is not. Each change of the word asks `list_files` and clears the
rows. A reply for any other query is dropped, so a fast typist never sees an old list. Enter or
tab puts `@path ` in place of the word. A folder ends in `/`, gets no space and lists one level
down. Escape closes the list until the word changes. At the very start
of a prompt the agents with an account come first (shared-session). **Why:** Claude Code reads `@path` in the
text itself, so a face only has to type it right.
**Rules out:** a timer debounce (stale replies are dropped instead, with no delay to tune).
