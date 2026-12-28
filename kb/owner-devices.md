---
anchors: [src/core/handler.ts#handle, src/core/device-admin.ts#deviceRequest, src/core/pool-sight.ts#reshaped, src/core/server.ts#startCore, src/tui/state.ts#State, src/web/complete.ts#WEB_COMMANDS]
date: 2026-12-26
---
# The owner's own devices invite and run pools, MCP and folders from anywhere

The owner is the core's machine and every device that may approve others (`mayApprove`), so a
phone or laptop paired as an approver makes invites (`worker` and `reach` in `create_ticket`,
pool invites too), reads and sets pools, guests' accounts, limits and notes, lists and switches
the agent's MCP servers, adds session folders, and writes profiles' folders and agents. The
welcome says so with `owner`, which both clients read instead of `local` for these.
Still the core's machine alone: `shutdown`, `[remote]`, image paths, and changing a paired
device's approver, worker, reach or limited flag.
**Why:** the owner asked for the web page to do what the terminal does, and the page is almost
always another device. **Rules out:** a separate role, since approvers are already the owner's.
