import type { Item } from "../../client/transcript.ts";

/** What a transcript row group is, for spacing: `start` is the top of a nested list. */
export type Kind = "prompt" | "step" | "text" | "block" | "start";

/** An expanded call, or one showing images, is a block: it gets the blank rows a run of one-line calls does not. */
export function kindOf(item: Item, expanded: Set<string>): Kind {
  if (item.kind === "tool" && (expanded.has(item.call) || item.result?.images?.length)) return "block";
  if (item.kind === "message") return "text";
  if (item.kind === "question" || item.kind === "subagent" || item.kind === "prompt") return "block";
  return "step";
}

/** Whether a blank row separates two neighbours: tool calls and thinking sit together, all else breathes. */
export function gap(before: Kind, after: Kind): boolean {
  if (before === "start") return false;
  return !(before === "step" && after === "step");
}
