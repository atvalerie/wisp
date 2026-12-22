---
anchors: [src/core/session.ts#Session]
date: 2026-12-22
---
# A turn that hits its profile's limit moves on once per profile, when asked

Off by default, except for a guest with a list of accounts (guest-accounts). With `[agent] switchOnLimit = true`, a turn that fails after a `rate_limit_event`
with status `rejected` (or an assistant error `rate_limit`) moves the agent to the next profile in
`switchOrder` (else config order) that is of the same agent, available, not known to be at its limit, and not yet
tried for this prompt. The core records `agent_profile` with a `reason` and sends the prompt again.
When none is left the turn fails naming the earliest reset. Limited profiles are kept for the
core's whole life until their reset passes or an `allowed` status comes.
**Why:** the owner's decision. Each profile once per prompt means it cannot loop.
**Rules out:** switching on other failures, or retrying the same profile.
