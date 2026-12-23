import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Action } from "./defaults.ts";
import type { Divider, Effect, Sizes, State } from "./state.ts";
import { type Geometry, geometry, MAIN_KEEP, SIDEBAR_MIN, sidebarWidth } from "./views/frame.ts";

/** Two presses on a divider this close together put its default back. */
export const DOUBLE_CLICK_MS = 400;

/** The side pane's share is kept within these, and the draw keeps both sides' minimums on top. */
const SHARE_MIN = 0.15;
const SHARE_MAX = 0.85;

/** Where the sidebar's edge and the side pane's divider are drawn, as columns and rows. */
export function dividers(
  state: State,
  g = geometry(state),
): { divider: Divider; x: number; y: number; height: number }[] {
  const out: { divider: Divider; x: number; y: number; height: number }[] = [];
  if (g.sidebar) {
    const left = state.settings.layout.sidebar === "left";
    out.push({
      divider: "sidebar",
      x: left ? g.sidebar.x + g.sidebar.width - 1 : g.sidebar.x,
      y: 0,
      height: g.sidebar.height,
    });
  }
  // The notes pane takes the side pane's place, and its share.
  const beside = g.side ?? g.notes;
  if (beside && !beside.full) out.push({ divider: "side", x: beside.rule, y: beside.y, height: beside.height });
  return out;
}

export function dividerAt(state: State, x: number, y: number): Divider | undefined {
  return dividers(state).find((d) => d.x === x && y >= d.y && y < d.y + d.height)?.divider;
}

/** A press on a divider starts a drag, or a second press soon after puts its default back. */
export function pressDivider(state: State, divider: Divider, effects: Effect[]) {
  const last = state.dividerPress;
  if (last?.divider === divider && state.now - last.at < DOUBLE_CLICK_MS) {
    state.dividerPress = undefined;
    state.drag = undefined;
    delete state.sizes[divider];
    effects.push({ kind: "saveSizes" });
    return;
  }
  state.dividerPress = { divider, at: state.now };
  state.drag = divider;
}

/** The dragged divider follows the pointer to column `x`. */
export function dragTo(state: State, x: number) {
  const g = geometry(state);
  if (state.drag === "sidebar") {
    const left = state.settings.layout.sidebar === "left";
    const cols = left ? x + 1 : state.size.width - x;
    state.sizes.sidebar = clampSidebar(state, cols);
  } else if (state.drag === "side" && (g.side ?? g.notes) && !(g.side ?? g.notes)!.full) {
    const { mainX, mainW } = main(state, g);
    state.sizes.side = clampShare((mainX + mainW - 3 - x) / (mainW - 2));
  }
}

/** The release keeps the size where the pointer left it. */
export function releaseDivider(state: State, x: number, effects: Effect[]) {
  if (!state.drag) return;
  dragTo(state, x);
  state.drag = undefined;
  effects.push({ kind: "saveSizes" });
}

/** The resize keys: a step of two columns for the sidebar, five percent for the side pane. */
export function resizeKey(state: State, action: Action, effects: Effect[]): boolean {
  if (action === "sidebarWider" || action === "sidebarNarrower") {
    if (!sidebarWidth(state)) return true;
    const by = action === "sidebarWider" ? 2 : -2;
    state.sizes.sidebar = clampSidebar(state, sidebarWidth(state) + by);
  } else if (action === "paneWider" || action === "paneNarrower") {
    const g = geometry(state);
    const beside = g.side ?? g.notes;
    if (!beside || beside.full) return true;
    const { mainW } = main(state, g);
    const now = beside.width / (mainW - 2);
    state.sizes.side = clampShare(now + (action === "paneWider" ? 0.05 : -0.05));
  } else {
    return false;
  }
  effects.push({ kind: "saveSizes" });
  return true;
}

function main(state: State, g: Geometry) {
  const side = g.sidebar?.width ?? 0;
  const mainX = state.settings.layout.sidebar === "left" ? side : 0;
  return { mainX, mainW: state.size.width - side };
}

const clampSidebar = (state: State, cols: number) =>
  Math.max(SIDEBAR_MIN, Math.min(state.size.width - MAIN_KEEP, Math.round(cols)));
const clampShare = (share: number) => Math.round(Math.max(SHARE_MIN, Math.min(SHARE_MAX, share)) * 1000) / 1000;

/** Where the sizes are kept: the client's own state, not the config file the owner writes. */
export function sizesPath(): string {
  const base = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(base, "wisp", "sizes.json");
}

/** The kept sizes. A missing or broken file is no sizes, so the `[layout]` defaults apply. */
export function loadSizes(path = sizesPath()): Sizes {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
    const sizes: Sizes = {};
    if (typeof raw.sidebar === "number" && raw.sidebar > 0) sizes.sidebar = Math.round(raw.sidebar);
    if (typeof raw.side === "number" && raw.side > 0 && raw.side < 1) sizes.side = raw.side;
    return sizes;
  } catch {
    return {};
  }
}

export function saveSizes(sizes: Sizes, path = sizesPath()) {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify(sizes)}\n`, { mode: 0o600 });
  } catch {
    // Sizes are a convenience: a read-only home keeps them for this run only.
  }
}
