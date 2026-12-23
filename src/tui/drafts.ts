import type { DraftPlace } from "../client/drafts.ts";
import type { Line } from "./grid.ts";
import { openView, type State } from "./state.ts";
import { clean, width as textWidth, truncate, truncateStart } from "./text.ts";

/** The most drafts shown over the prompt box, the newest kept. */
export const DRAFTS_SHOWN = 3;

/**
 * What the others attached see of this prompt box (kb/drafts.md): its text, or what a picker took
 * over as its filter. Nothing while the box holds a note for guests.
 */
export function draftNow(state: State): { place?: DraftPlace; text: string } {
  if (state.open === undefined || state.connection.state !== "connected") return { text: "" };
  const place = { core: state.at, session: state.open };
  if (state.noteEdit) return { place, text: "" };
  return { place, text: state.panel?.saved?.text ?? state.editor.text };
}

/** The others' drafts in the open session, one line each, the name first, the end of the text kept. */
export function draftRows(state: State, width: number): Line[] {
  const drafts = (openView(state)?.drafts ?? []).filter((d) => d.text.trim());
  const { ellipsis } = state.settings.glyphs;
  return drafts.slice(-DRAFTS_SHOWN).map((d) => {
    const lead = `${truncate(clean(d.name), 20, ellipsis)}   `;
    const text = clean(d.text)
      .trim()
      .replace(/\s*\n\s*/g, " ");
    const room = Math.max(1, width - textWidth(lead));
    return [{ text: lead + truncateStart(text, room, ellipsis), style: { fg: "textDim" } }];
  });
}
