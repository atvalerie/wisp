---
anchors: [src/web/stick.ts#stickToEnd, src/web/session.ts#drawTurns, src/web/style.css]
date: 2026-12-21
---
# The conversation follows its end by the person's scrolling, not by the draw

Whether to follow the end is set by scroll events only, and a ResizeObserver on each turn keeps
the end in view as a turn grows. Turns are updated in place, never all taken out and put back,
and the last turn is never `content-visibility: auto`.
**Why:** off-screen turns skip layout, so a new or re-attached turn counts as 240px until the
next frame. The draw scrolled to that guessed end, near the last finished message, then the turn
grew, and the next draw read the gap as a scroll up and stopped following.
**Rules out:** deciding at draw time from the distance to the end.
