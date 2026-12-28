---
anchors: [src/core/guest-plan.ts#guestPlan, src/core/guest-limits.ts#GuestLimits, src/core/guest-limits.ts#guestBlock, src/core/guest-limits.ts#turnRefusal, src/core/session.ts#Session.guestCheck, src/core/session.ts#Session.limitedBy, src/core/handler.ts#handle, src/core/device-admin.ts#deviceRequest, src/tui/guest-limits.ts#limitsKey]
date: 2026-12-26
---
# A limited device's turn is refused over the owner's reserve, its allowance or a cap

Limited: every device of `own` reach, and one of `all` reach whose `limited` flag the core's
machine set (`set_device`, refused from any device, the top row of its limits on /devices).
`guest-limits.json`, set from the owner's own devices (kb/owner-devices.md): a reserve (a fresh kept percent at or over it
stops limited devices on that account), an allowance in percent points per account per window (its
own, else its pools' splits (kb/pool-accounts.md), else the `pool` split among the limited devices that can use the account, a full-access one
counting for every account), caps on models, highest effort and turns at once. Over the reserve or
an allowance the prompt moves to the next account of a guest's list, else `over_limit`, unrecorded.
A running turn is stopped past its allowance by `OVERRUN_MARGIN`. `agent_options` lists only what
it may pick, and its new sessions start inside the caps. Estimates come from kb/plan-rate.md.
**Why:** the owner pays, and a friend may need full access to run on the owner's machine. A
person's turn is held by its own device, a turn the agent starts by the session's starter (its
creator's device, else its worker's), wherever it runs. The core's machine is never held.
