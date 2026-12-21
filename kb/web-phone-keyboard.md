---
anchors: [src/web/phone.ts#fitViewport, src/web/phone.ts#KEYBOARD, src/web/phone.ts#SETTLE, src/web/phone.css]
date: 2026-12-21
---
# With the keyboard up on a phone, the prompt is what stays in sight

The composer may shrink, and the card, queue, pictures and command list over the prompt shrink
and scroll first, so the prompt row never leaves the screen. Heights use `--vvh`, never `vh`:
iOS measures `vh` without the keyboard. The keyboard is up below 0.8 of the tallest viewport
seen at that width. Then `body.keyboard` hides the bar's row, and the picture and / row once
something is typed. iOS 26 shrinks the layout for the keyboard, scrolls the page and takes that
scroll off the visual height again (267 at offset 98 with 365 on screen), so a shrunk layout
gives the height. iOS may not report the end of the keyboard's slide, so the viewport is read
again a few times over 800 ms, and the page scrolls back to the top once the keyboard goes.
**Why:** a question card or a long prompt pushed the prompt off the screen, and a stale
viewport left it pushed up. **Rules out:** a CSS height query, which iOS does not change.
