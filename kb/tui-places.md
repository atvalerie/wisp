---
anchors: [src/tui/places.ts#stepPlace, src/tui/places.ts#pickPlace, src/client/places.ts#computers, src/tui/views/sidebar.ts#sidebarRows, src/tui/views/sidebar-foot.ts#sidebarFoot, src/tui/views/sidebar.ts#sidebarWindow, src/tui/places.ts#keepSidebar]
date: 2026-12-17
---
# The sidebar is the place picker: computer, then folder, then sessions

`computers` lists, per core, the computer that runs the agents and each other computer, the one this
client runs on first and marked `here`, a guest's marked `guest`, one that left `away` with its
sessions kept. A computer's folders are those its sessions run in plus the one it has open now.
Computer rows and folder rows are picked by a click or the session keys (`stepPlace`). The next
prompt starts a session in the folder, or in a computer's base folder (its shared folder, or the
home folder of the computer that runs the agents). A folder outside what its computer shares now
reads `not shared`. A guest sees only its own computer, with no heading. Paths show `~` for the
home of their own computer when known, cut from the left keeping whole last folders. Pinned under
the list: the shown session's account (else the default) with its limit meters, which then leave the
bar, and a `settings` row. Short, the usage goes first. The list scrolls above them, held on its rows
(`sidebarWindow`), and the keys scroll it the least to keep the pick in view (`keepSidebar`).
**Why:** a session runs in a folder on a computer, so that is what the list shows.
