---
anchors: [src/core/profiles.ts#readProfiles, src/core/profiles.ts#backendOf, src/core/backends.ts#backends]
date: 2026-12-22
---
# A profile says which agent runs on it

`[profiles.<name>] agent = "codex"` makes a profile Codex's, with `dir` as its `CODEX_HOME`, or
Codex's own folder without one. The rest are Claude Code's, `default` included. A session takes its
agent from the profile it starts on, and `backends` maps each agent to its driver and probes.
Picking another agent's profile later brings that agent into the session (shared-session). A
model and an effort are one agent's own words, so a default or a `like` applies only to the same agent.
Switching on a limit and a guest's list of accounts stay with the agent the prompt went to.
**Why:** the owner's choice. An account already belongs to one agent, so nothing new has to be picked.
**Rules out:** an agent setting beside the profile, which could contradict it.
