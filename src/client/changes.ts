import type { FileChange } from "../protocol.ts";
import type { Item, Turn } from "./transcript.ts";

/** `call`: empty when only outlined turns changed it, which have no calls to show. */
export type Changed = { path: string; added: number; removed: number; call: string };

/** Each changed file with its totals and the last call that changed it, the latest first. */
export function changedFiles(turns: Turn[]): Changed[] {
  const files = new Map<string, Changed>();
  const add = (change: FileChange, call: string) => {
    const was = files.get(change.path);
    files.delete(change.path);
    files.set(change.path, {
      path: change.path,
      added: (was?.added ?? 0) + change.added,
      removed: (was?.removed ?? 0) + change.removed,
      call,
    });
  };
  const visit = (items: Item[]) => {
    for (const item of items) {
      if (item.kind === "subagent") visit(item.items);
      if (item.kind !== "tool") continue;
      const change = item.result?.change;
      if (change) add(change, item.call);
      visit(item.children);
    }
  };
  for (const turn of turns) {
    for (const change of turn.changes ?? []) add(change, "");
    visit(turn.items);
  }
  return [...files.values()].reverse();
}
