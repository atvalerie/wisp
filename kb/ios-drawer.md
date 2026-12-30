---
anchors: [ios/Sources/Wisp/UI/RootView.swift, ios/Sources/Wisp/Model/AppModel.swift, ios/Sources/Wisp/UI/Drawer.swift]
date: 2026-12-28
---
# The iPhone drawer opens from a sideways swipe anywhere, and the chat holds still meanwhile

The drag takes the axis the finger first moves along. Sideways moves the drawer and disables the
lists' scrolling until the finger lifts. Up or down is left to the lists. The release animates on
from where the finger left the drawer, and the drawer fades as the chat covers it. A drawer
button ignores a lift within 0.3 s of a sideways move, which would otherwise open a session.
**Why:** with a check on every move, a swipe scrolled the chat as it opened the drawer. Ending
the drag without animation snapped the chat shut for a frame before it slid open. Drawer text
was seen through the chat while it closed. **Rules out:** an edge-only swipe, which people missed.
