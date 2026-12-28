// What an attach sends of older turns: their prompts and ends, not their work (kb/attach-outline.md).
import type { Event } from "../protocol.ts";

/** Gone from an outlined turn: what it did between its prompt and its end. */
const WORK = new Set<Event["type"]>([
  "thinking",
  "message",
  "tool_call",
  "asked",
  "answered",
  "subagent_started",
  "subagent_model",
  "subagent_ended",
  "cancel_requested",
  "peer_sent",
  "file_received",
]);

const sizes = new WeakMap<Event, number>();

function sizeOf(event: Event): number {
  let size = sizes.get(event);
  if (size === undefined) {
    size = JSON.stringify(event).length;
    sizes.set(event, size);
  }
  return size;
}

/**
 * The seq whole turns start at: those before `end` that fit in `budget` bytes, newest first, at
 * least one. A turn still running, or one with a question unanswered, is always whole.
 */
export function outlineCut(events: readonly Event[], budget: number, end = events.length): number {
  let cut = end;
  let bytes = 0;
  for (let i = end - 1; i >= 0; i--) {
    const event = events[i]!;
    bytes += sizeOf(event);
    if (event.type !== "prompt") continue;
    if (cut !== end && bytes > budget) break;
    cut = i;
  }
  if (cut === end || !events.slice(0, cut).some((e) => e.type === "prompt")) return 0;
  const kept = Math.min(cut, pinned(events));
  for (let i = kept; i > 0; i--) if (events[i]!.type === "prompt") return i;
  return 0;
}

/** The first seq that must be whole: the prompt of a turn not ended, or a question not answered. */
function pinned(events: readonly Event[]): number {
  const open = new Map<string, number>();
  const asked = new Map<string, number>();
  for (const e of events) {
    if (e.type === "prompt") open.set(e.agent, e.seq);
    else if (e.type === "turn_ended") open.delete(e.agent);
    else if (e.type === "asked") asked.set(e.ask, e.seq);
    else if (e.type === "answered") asked.delete(e.ask);
  }
  return Math.min(Infinity, ...open.values(), ...asked.values());
}

/** How each event before `cut` is sent: as it is, slimmed, or not at all. */
export function outliner(events: readonly Event[], cut: number): (event: Event) => Event | undefined {
  // Only an agent's last context before the cut says anything once the turns are gone.
  const lastContext = new Map<string, number>();
  for (let i = 0; i < cut; i++) {
    const e = events[i]!;
    if (e.type === "agent_context") lastContext.set(e.agent, e.seq);
  }
  return (event) => {
    if (event.seq >= cut) return event;
    if (WORK.has(event.type)) return undefined;
    if (event.type === "agent_context") return lastContext.get(event.agent) === event.seq ? event : undefined;
    if (event.type !== "tool_result") return event;
    // The file counts stay: the session's changed files and their lines are counted from them.
    if (!event.change) return undefined;
    const { path, added, removed } = event.change;
    return { ...event, text: "", images: undefined, change: { path, added, removed } };
  };
}
