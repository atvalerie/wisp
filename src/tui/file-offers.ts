// Files other computers send to this one: the offer to accept, a short progress in the bar, and
// what arrived, for /files (kb/file-transfers.md).
import { sizeText } from "../files/names.ts";
import type { CoreMessage, FileProgress } from "../protocol.ts";
import type { Line } from "./grid.ts";
import { chord, type Key } from "./keys.ts";
import { type Effect, notice, type PanelRow, type State } from "./state.ts";
import { clean, width as textWidth, truncate } from "./text.ts";

/** A file sent here, or a fetch of one of this computer's (kb/file-fetch.md). */
type Offer = Extract<CoreMessage, { type: "file_offer" | "file_request" }>;

/** An offer or request shown in the prompt box until it is answered, ends, or runs out of time. */
export type FileOffer = Offer & { answer(accept: boolean): void };

/** What arrived on this computer since this screen opened, newest first. */
export type Arrival = { from: string; name: string; path: string; bytes: number; at: number };

const KEPT = 20;

/** Shows an offer. `answer` is called once, with false when it times out unanswered. */
export function offerArrived(state: State, offer: Offer, answer: (accept: boolean) => void, changed: () => void) {
  let done = false;
  const once = (accept: boolean) => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    state.fileOffers = (state.fileOffers ?? []).filter((o) => o.transfer !== offer.transfer);
    answer(accept);
    changed();
  };
  const timer = setTimeout(() => once(false), Math.max(0, offer.expiresAt - Date.now()));
  state.fileOffers = [...(state.fileOffers ?? []), { ...offer, answer: once }];
  changed();
}

/** Asked by a worker of this screen: true when the person accepts. */
export function offerDecided(state: State, offer: Offer, changed: () => void): Promise<boolean> {
  return new Promise((resolve) => offerArrived(state, offer, resolve, changed));
}

export function offerEnded(state: State, transfer: string) {
  state.fileOffers = (state.fileOffers ?? []).filter((o) => o.transfer !== transfer);
}

/** y accepts the first offer, n or escape refuses it. Other keys go on as usual. */
export function fileOfferKey(state: State, key: Key): boolean {
  const offer = state.fileOffers?.[0];
  if (!offer) return false;
  const actions = state.settings.bindings.get(chord(key)) ?? [];
  if (actions.includes("answerAllow")) offer.answer(true);
  else if (actions.includes("answerReject") || key.name === "escape") offer.answer(false);
  else return false;
  return true;
}

/**
 * `nook sends build.zip   4.2 MB   y - accept   n - refuse`, or `nook asks for ~/a.zip   y - allow
 * n - refuse`, in place of the prompt.
 */
export function offerLine(state: State, width: number): Line {
  const offer = state.fileOffers![0]!;
  const { keys, glyphs } = state.settings;
  const fetch = offer.type === "file_request";
  const yes = keys.answerAllow[0] ?? "";
  const no = keys.answerReject[0] ?? "";
  const hints: Line = [
    { text: yes, style: { fg: "warn", bold: true }, click: yes },
    { text: fetch ? " - allow" : " - accept", style: { fg: "text" }, click: yes },
    { text: "   " },
    { text: no, style: { fg: "warn", bold: true }, click: no },
    { text: " - refuse", style: { fg: "text" }, click: no },
  ];
  const said = fetch ? `${clean(offer.from)} asks for ${clean(offer.path)}` : sentText(offer);
  const note = offer.note ? `   ${clean(offer.note)}` : "";
  const room = width - 2 - textWidth(hints.map((s) => s.text).join("")) - 3;
  return [
    { text: `${glyphs.question} `, style: { fg: "warn", bold: true } },
    { text: `${truncate(said + note, Math.max(1, room), glyphs.ellipsis)}   `, style: { fg: "warn" } },
    ...hints,
  ];
}

function sentText(offer: Extract<Offer, { type: "file_offer" }>): string {
  const what = offer.files > 1 ? `${offer.files} files` : sizeText(offer.bytes);
  return `${clean(offer.from)} sends ${clean(offer.name)}   ${offer.files > 1 ? `${what}   ${sizeText(offer.bytes)}` : what}`;
}

/**
 * A transfer's progress, as a notice in the bar while it runs and when it ends. `here`: it went to
 * this computer, so it is kept for /files.
 */
export function progressArrived(state: State, p: FileProgress, here: boolean) {
  const what = `${p.from === state.machine && !here ? "send" : `${clean(p.from)} sends`} ${clean(p.name)}`;
  if (p.state === "waiting") return;
  if (p.state === "sending") {
    const percent = p.bytes ? Math.floor((p.sent / p.bytes) * 100) : 0;
    notice(state, `${what} to ${clean(p.to)}   ${percent}%`, "textDim", 5000);
  } else if (p.state === "done") {
    if (here) {
      const arrival = { from: p.from, name: p.name, path: p.text ?? "", bytes: p.bytes, at: Date.now() };
      state.arrivals = [arrival, ...(state.arrivals ?? [])].slice(0, KEPT);
      notice(state, `${clean(p.from)} sent ${clean(p.name)}   ${sizeText(p.bytes)}`, "success", 8000, "/files - list");
    } else {
      notice(state, `${clean(p.name)} reached ${clean(p.to)}`, "success", 5000);
    }
  } else {
    notice(state, `${clean(p.name)} did not reach ${clean(p.to)}: ${clean(p.text ?? "")}`, "warn", 8000);
  }
}

/** Enter on a `/files` row: its path goes to the clipboard. */
export function copyArrival(state: State, row: PanelRow, effects: Effect[]) {
  if (!row.detail) return;
  effects.push({ kind: "copy", text: row.detail });
  notice(state, "path copied", "textDim", 2000);
}

/** `/files`: what arrived here, newest first. Enter copies the path. */
export function arrivalRows(state: State): PanelRow[] {
  const rows = (state.arrivals ?? []).map((a, i) => ({
    id: String(i),
    label: a.name,
    description: `from ${a.from}   ${sizeText(a.bytes)}`,
    detail: a.path,
  }));
  return rows.length ? rows : [{ id: "", label: "nothing arrived yet", heading: true }];
}
