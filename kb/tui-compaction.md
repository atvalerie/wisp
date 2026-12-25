---
anchors: [src/tui/views/parts.ts#meter, src/tui/state.ts#applyUpdate, src/tui/views/transcript.ts#turnRows]
date: 2026-12-25
---
# A compaction is a mark on the context meter and a rule where it happened

When `context.compactAt` is known, the meter cell at that share is `meterMark` (`┃`) in `text`,
whether the used part is short of it or past it. Cells past it are `meterBeyond` (`─`) in
`meterSpent`, since the agent compacts before it gets there. Each `compacted` event is kept per session
with the turn and the number of that turn's items before it, and drawn there as a rule:
`── compacted automatically  412k to 38k ───`, or `on request`, or `while idle`, and `from 26k`
without an after size. **Why:** the owner wants to see how far auto-compaction is and when the agent forgot.
A thin tick in a strong role reads on both the grey used part and the coloured rest.
**Rules out:** a colour change alone (lost on the grey part), and `AgentView.compacted`, which
keeps only the last one.
