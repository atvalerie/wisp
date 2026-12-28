---
anchors: [tools/shots.ts#hero, tools/shots.ts#handoff, tools/shots.ts#svg]
date: 2026-12-25
---
# The README's screenshots are drawn from the renderer, not captured

`bun tools/shots.ts` feeds a scripted session into the same `frame()` the terminal client paints,
and writes each cell as SVG text in the default theme's colours, then a PNG through ImageMagick.
**Why:** a capture needs a real turn, which tests never run, and it shows whatever private
sessions and folders are on screen. A scripted one is the same on every run, so a change to the
look is one command away from new pictures. Box glyphs are drawn as lines because a font's
glyphs don't meet across cells the way a terminal joins them. **Rules out:** a kitty window on the
desktop plus `grim`, which pops up on the owner's screen and needs a session to show.
