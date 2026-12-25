---
anchors: [src/tui/resize.ts#pressDivider, src/tui/resize.ts#dragTo, src/tui/resize.ts#resizeKey, src/tui/resize.ts#loadSizes, src/tui/views/frame.ts#sidebarWidth, src/tui/views/side.ts#sideSplit, src/web/side-drag.ts#startSideDrag]
date: 2026-12-25
---
# Dividers drag to resize, and the sizes outlive a restart

The sidebar's edge and the rule beside the subagent pane are dividers. A press on one starts a drag
(mouse mode 1002 reports motion while a button is held), the divider is drawn in the accent while
held, and the release keeps the size. A second press within `DOUBLE_CLICK_MS` puts the default back.
`alt+shift+left/right` and `alt+-`/`alt+=` do the same by key. Sizes live in `state.sizes`, the
sidebar as columns and the pane as a share, saved to `$XDG_STATE_HOME/wisp/sizes.json`, and win over
`[layout] sidebarWidth` and `sidePanePercent` until reset. The settings screen shows "dragged to".
At draw time a dragged sidebar shrinks to leave `MAIN_KEEP` columns, never under `SIDEBAR_MIN`, and
the pane keeps `SIDE_MIN` and `MAIN_MIN`. Prose uses the whole width unless `[layout] proseWidth` is set above 0, and
code and tables always do. The page drags its sidebar the same way on a desktop, kept in
localStorage. **Why:** one width does not suit a 300-column screen and a laptop alike.
