---
anchors: [src/tui/grid.ts#Span, src/tui/mouse.ts#clicked, src/tui/ask-form.ts#formClick, src/tui/views/screen.ts#hintLine, src/tui/devices.ts#devicesMouse, src/tui/settings-screen.ts#settingsMouse]
date: 2026-12-27
---
# A click on a menu does what its key does

A span may carry `click`: a key chord, or `row:N` / `tab:N` in the agent's question form. A click
on it runs that key through the normal input path, so the hint `r - rename` clicked is `r`
pressed. On /devices and /settings the first click picks a row and a click on the picked row is
enter. **Why:** one path for keys and clicks keeps them from drifting apart, and picking first
stops a stray click from flipping a switch or making a ticket. **Rules out:** separate click
handlers per screen, which each had to copy what the key did.
