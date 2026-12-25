---
anchors: [src/tui/term.ts#ENTER, src/tui/mouse.ts#onMouse, src/tui/views/tool.ts#toolRows, src/tui/keys.ts#Input]
date: 2026-12-25
---
# The UI asks the terminal for clicks, the wheel and drags, and Shift still selects text

Modes 1002 and 1006 (SGR) report presses, releases, the wheel and motion while a button is held.
Wheel scrolls the transcript, the sidebar or the keys overlay, whichever is under the pointer. A
click picks a session or expands the tool call (or unfolds the steps) under it, and a click anywhere
inside an open call or thinking block closes it, as in Claude Code. Right-click opens
the menu (`tui-menu`). A left drag moves a divider (`tui-resize`) or selects transcript text
(`tui-selection`). **Why:** grabbing the mouse takes the terminal's own drag-selection away, and
under Shift it spans the sidebar too, so wisp selects within the transcript itself. Kitty (and
most terminals) still select with Shift held.
**Rules out:** 1003, every motion: constant input for nothing we use.
