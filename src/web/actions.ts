import type { ImageInput } from "../protocol.ts";
import { typedDir } from "./add-dir.ts";
import { keepCore } from "./identity.ts";
import type { Deps } from "./pairing.ts";
import { rememberChange } from "./remember.ts";
import { agentOf, backgroundSheet, changesSheet, SAME_MODEL, sheetFor, subagentSheet } from "./sheets.ts";
import { notice, type Sheet } from "./state.ts";

export type { Deps } from "./pairing.ts";
export { confirmed, startPairing } from "./pairing.ts";

export async function send(d: Deps, text: string, images: ImageInput[] = []): Promise<boolean> {
  const { state } = d;
  if (!state.open || (!text.trim() && !images.length)) return false;
  if (!images.length && (await typedDir(d, text))) return true;
  const sent = await d.link.request({
    type: "prompt",
    session: state.open,
    text,
    ...(images.length ? { images } : {}),
  });
  return sent !== undefined;
}

/** Counts sheets asked for and closed, so a picker's options that come late open nothing closed since. */
let asks = 0;

/** Closes the sheet now. One still loading its options stays closed. */
export function closeSheet(d: Pick<Deps, "state" | "changed">) {
  asks++;
  d.state.sheet = undefined;
  d.changed();
}

/** The sheets that draw their own rows from the state, by their titles. */
const OWN: Partial<Record<Sheet["kind"], string>> = {
  bar: "Status",
  files: "Files",
  usage: "Usage",
  keys: "Gestures",
  notes: "Notes",
};

export async function openSheet(d: Deps, kind: Sheet["kind"], model?: string) {
  const { state } = d;
  const { open, core } = state;
  const own = OWN[kind];
  if (own) {
    asks++;
    state.sheet = { title: own, kind, options: [] };
    d.changed();
    return;
  }
  if (!open) return;
  const ask = ++asks;
  if (kind === "subagents" || kind === "changes" || kind === "background") {
    state.sheet =
      kind === "subagents" ? subagentSheet(state) : kind === "changes" ? changesSheet(state) : backgroundSheet(state);
    d.changed();
    return;
  }
  let options = state.options;
  if (!options) {
    const got = await d.link.request({ type: "agent_options", session: open });
    if (!got || state.open !== open || state.core !== core || ask !== asks) return;
    options = state.options = { models: got.models, modes: got.modes, profiles: got.profiles, commands: got.commands };
  }
  state.sheet = sheetFor(kind, options, state, model);
  d.changed();
}

/** A model with efforts asks for the effort next. */
export async function picked(d: Deps, id: string) {
  const { state } = d;
  const { sheet, open, core, options } = state;
  if (!sheet || !open) return;
  closeSheet(d);
  if (sheet.kind === "model" && options?.models.find((m) => m.id === id)?.efforts.length)
    return openSheet(d, "effort", id);
  const change = configureChange(sheet, id, !!agentOf(state)?.ultracode);
  const took = await d.link.request({ type: "configure_agent", session: open, ...change }, core);
  const worker = state.views.get(open)?.transcript.worker?.name;
  const backend = agentOf(state)?.backend;
  if (took) rememberChange({ core, worker, backend }, change);
  if (state.open === open && state.core === core) state.options = undefined;
  d.changed();
}

function configureChange(sheet: Sheet, id: string, ultracode: boolean) {
  if (sheet.kind === "model") return { model: id };
  if (sheet.kind === "effort" && id === "ultracode") return { model: sheet.model, ultracode: !ultracode };
  if (sheet.kind === "effort") return { model: sheet.model, effort: id };
  if (sheet.kind === "mode") return { mode: id };
  if (sheet.kind === "subagentModel") return { subagentModel: id === SAME_MODEL ? null : id };
  return { profile: id };
}

/** The key stays what identifies a core, so renaming leaves its pinning untouched. */
export async function renameCore(d: Deps, from: string, to: string) {
  const { state } = d;
  const name = to.trim();
  const core = state.cores.find((c) => c.name === from);
  if (!core || !name || name === from) return;
  if (state.cores.some((c) => c.name === name)) {
    notice(state, `there is a computer named ${name}`, "warn");
    d.changed();
    return;
  }
  const shown = state.core === from;
  state.cores = await keepCore(d.store, { ...core, name }, true);
  d.link.detachCore(from);
  if (shown) d.link.attachCore(name);
  else d.link.connectAll();
  if ((await d.store.get<string>("last")) === from) await d.store.set("last", name);
  d.changed();
}
