import type { Option } from "../protocol.ts";

export const BYPASS = "bypassPermissions";

/**
 * The permission modes every agent of wisp has, by Claude Code's own ids (kb/codex-modes.md). In the
 * order its Shift+Tab cycles through the common ones.
 */
export const MODES = [
  { id: "default", name: "Ask", description: "Asks before edits and commands that are not allowed yet" },
  {
    id: "acceptEdits",
    name: "Accept edits",
    description: "Edits files in the folder without asking, asks for the rest",
  },
  { id: "plan", name: "Plan", description: "Reads and plans, changes nothing until the plan is approved" },
  { id: "auto", name: "Auto", description: "A classifier approves or refuses each request" },
  // Strict and Yolo last and side by side: they read as opposites.
  { id: "dontAsk", name: "Strict", description: "Never asks, refuses what is not allowed" },
  { id: BYPASS, name: "Yolo", description: "Never asks, allows everything" },
] as const satisfies Option[];

export function modesFor(allowBypass: boolean): Option[] {
  return MODES.filter((m) => m.id !== BYPASS || allowBypass).map((m) => ({ ...m }));
}
