// Pools on the devices screen (kb/tui-pools.md): one row each, and a page that edits one.

import { profileLabel } from "../client/accounts.ts";
import type { Connection } from "../client/connection.ts";
import { linkUrl } from "../client/session-link.ts";
import type { LimitValues, Pool, RequestBody } from "../protocol.ts";
import type { Action } from "./defaults.ts";
import type { Line } from "./grid.ts";
import type { Key } from "./keys.ts";
import { editLine } from "./rename.ts";
import { type Effect, notice, type State } from "./state.ts";
import type { PoolView } from "./types.ts";
import type { SettingRow } from "./views/settings.ts";

/** What left and right move a share by, in percent points. */
const STEP = 5;
const WINDOWS: { key: keyof LimitValues; label: string }[] = [
  { key: "five_hour", label: "share 5 hours" },
  { key: "seven_day", label: "share 7 days" },
];

const heading = (text: string): SettingRow => ({ line: [{ text, style: { fg: "accent2", bold: true } }] });

/** A pool's row on the devices screen: its name, its members, and its accounts. */
export function poolRow(state: State, pool: Pool): SettingRow {
  const names = pool.members.map((id) => state.devicesView?.devices?.find((d) => d.id === id)?.name ?? "gone");
  const accounts = (pool.profiles ?? []).map((id) => profileLabel(state.profiles, id)).join(" > ");
  const line: Line = [
    { text: `  ${pool.name}   `, style: { fg: "text" } },
    { text: names.length ? names.join(", ") : "nobody yet", style: { fg: names.length ? "textDim" : "textMute" } },
  ];
  if (accounts) line.push({ text: `   ${accounts}`, style: { fg: "textDim" } });
  const split = WINDOWS.flatMap((w) => (pool.share?.[w.key] === undefined ? [] : [`${w.label} ${pool.share[w.key]}%`]));
  if (split.length) line.push({ text: `   ${split.join("   ")}`, style: { fg: "textDim" } });
  return { id: `pool.${pool.id}`, act: { kind: "keys" }, hint: "enter - edit", line };
}

/** The pools part of the devices screen, at the computer that runs the agents. */
export function poolRows(state: State): SettingRow[] {
  const rows: SettingRow[] = [{ line: [] }, heading("Pools")];
  for (const pool of state.pools ?? []) rows.push(poolRow(state, pool));
  rows.push({
    id: "newPool",
    act: { kind: "keys" },
    line: [{ text: `  ${state.settings.glyphs.plus} new pool`, style: { fg: "text" } }],
    hint: "enter - make one",
  });
  return rows;
}

/** Opens the page for `pool`, or for a new one. */
export function startPool(state: State, pool?: Pool) {
  const members = new Set(pool?.members ?? []);
  const profiles = pool?.profiles ?? [];
  const order = [...profiles, ...state.profiles.map((p) => p.id).filter((id) => !profiles.includes(id))];
  state.devicesView!.pool = {
    ...(pool ? { id: pool.id } : {}),
    name: { text: pool?.name ?? "", cursor: (pool?.name ?? "").length },
    naming: !pool,
    members: (state.devicesView?.devices ?? []).map((d) => ({ id: d.id, on: members.has(d.id) })),
    accounts: order.map((id) => ({ id, on: profiles.includes(id) })),
    share: { ...pool?.share },
    selected: 0,
  };
}

type Item =
  | { kind: "member"; i: number }
  | { kind: "account"; i: number }
  | { kind: "share"; key: keyof LimitValues }
  | { kind: "invite" }
  | { kind: "delete" };

function items(view: PoolView): Item[] {
  return [
    ...view.members.map((_, i) => ({ kind: "member" as const, i })),
    ...view.accounts.map((_, i) => ({ kind: "account" as const, i })),
    ...WINDOWS.map((w) => ({ kind: "share" as const, key: w.key })),
    ...(view.id ? [{ kind: "invite" as const }, { kind: "delete" as const }] : []),
  ];
}

/** The request that saves the page. */
function saved(view: PoolView): Effect {
  const share = Object.fromEntries(Object.entries(view.share).filter(([, v]) => v !== undefined && v > 0));
  return {
    kind: "pool",
    request: {
      type: "set_pool",
      ...(view.id ? { pool: view.id } : {}),
      name: view.name.text.trim(),
      members: view.members.filter((m) => m.on).map((m) => m.id),
      profiles: view.accounts.filter((a) => a.on).map((a) => a.id),
      share,
    },
  };
}

/** Space picks a member or account, the reorder keys move an account, left and right change a share. */
export function poolKey(state: State, key: Key, actions: Action[], effects: Effect[]): boolean {
  const devices = state.devicesView!;
  const view = devices.pool!;
  if (view.naming) {
    if (key.name === "escape") {
      if (view.id) view.naming = false;
      else devices.pool = undefined;
    } else if (key.name === "enter") {
      if (view.name.text.trim()) view.naming = false;
      else notice(state, "a pool needs a name", "warn");
    } else {
      const next = editLine(view.name, key, actions);
      if (next) view.name = next;
    }
    return true;
  }
  const list = items(view);
  const at = list[view.selected];
  if (view.confirm) {
    view.confirm = false;
    if ((key.text ?? key.name) === "y" && view.id) {
      effects.push({ kind: "pool", request: { type: "delete_pool", pool: view.id } });
      devices.pool = undefined;
    }
    return true;
  }
  if (key.name === "escape" || actions.includes("devices")) {
    devices.pool = undefined;
  } else if (actions.includes("relabel")) {
    view.naming = true;
  } else if (actions.includes("moveUp") || actions.includes("moveDown")) {
    if (at?.kind !== "account") return true;
    const to = at.i + (actions.includes("moveUp") ? -1 : 1);
    if (to < 0 || to >= view.accounts.length) return true;
    [view.accounts[at.i], view.accounts[to]] = [view.accounts[to]!, view.accounts[at.i]!];
    view.selected += to - at.i;
  } else if (actions.includes("up")) {
    view.selected = Math.max(0, view.selected - 1);
  } else if (actions.includes("down")) {
    view.selected = Math.min(list.length - 1, view.selected + 1);
  } else if (key.name === "space" || key.text === " ") {
    if (at?.kind === "member") view.members[at.i]!.on = !view.members[at.i]!.on;
    if (at?.kind === "account") view.accounts[at.i]!.on = !view.accounts[at.i]!.on;
  } else if ((key.name === "left" || key.name === "right") && at?.kind === "share") {
    const by = key.name === "left" ? -STEP : STEP;
    const next = Math.max(0, Math.min(100, (view.share[at.key] ?? 0) + by));
    if (next) view.share[at.key] = next;
    else delete view.share[at.key];
  } else if (key.name === "enter" && at?.kind === "invite" && view.id) {
    // The page's other changes are saved first, so the invite joins the pool as it is shown.
    effects.push(saved(view));
    effects.push({ kind: "device", request: { type: "create_ticket", worker: true, pool: view.id } });
    devices.pool = undefined;
  } else if (key.name === "enter" && at?.kind === "delete") {
    view.confirm = true;
  } else if (key.name === "enter") {
    effects.push(saved(view));
    devices.pool = undefined;
  }
  return true;
}

export function poolPageRows(state: State, view: PoolView): SettingRow[] {
  const { glyphs, keys } = state.settings;
  const mark = (on: boolean) => ({ text: `  ${on ? glyphs.current : " "} `, style: { fg: "accent" } });
  const title = view.name.text.trim() || "New pool";
  const rows: SettingRow[] = [];
  if (view.naming) {
    const after = [{ text: "enter - keep   escape - drop", style: { fg: "textMute" } }];
    rows.push({ id: "pool.name", act: { kind: "keys" }, field: { editor: view.name, after }, line: [{ text: "" }] });
  } else {
    rows.push(heading(`Pool ${title}`));
  }
  const save = "enter - save   escape - back";
  rows.push({ line: [] }, heading("Members"));
  if (!view.members.length) rows.push({ line: [{ text: "  no devices yet", style: { fg: "textMute" } }] });
  view.members.forEach((m, i) => {
    const d = state.devicesView?.devices?.find((x) => x.id === m.id);
    rows.push({
      id: `pool.item.${i}`,
      act: { kind: "keys" },
      hint: `space - ${m.on ? "leave out" : "add"}   ${keys.relabel[0] ?? ""} - rename   ${save}`,
      line: [
        mark(m.on),
        { text: d?.name ?? "gone", style: { fg: m.on ? "text" : "textMute" } },
        ...(d?.reach === "own" ? [{ text: "   guest", style: { fg: "accent2" } }] : []),
      ],
    });
  });
  rows.push({ line: [] }, heading("Accounts"));
  const move = `${keys.moveUp[0] ?? ""}/${keys.moveDown[0] ?? ""} - move`;
  let n = 0;
  view.accounts.forEach((a, i) => {
    const place = a.on ? `${++n}.` : "  ";
    rows.push({
      id: `pool.item.${view.members.length + i}`,
      act: { kind: "keys" },
      hint: `space - ${a.on ? "drop" : "use"}   ${move}   ${save}`,
      line: [
        { ...mark(a.on), text: `${mark(a.on).text}${place} ` },
        { text: profileLabel(state.profiles, a.id), style: { fg: a.on ? "text" : "textMute" } },
      ],
    });
  });
  const first = view.members.length + view.accounts.length;
  rows.push({ line: [] });
  WINDOWS.forEach((w, i) => {
    const value = view.share[w.key];
    rows.push({
      id: `pool.item.${first + i}`,
      act: { kind: "keys" },
      hint: `left/right - change   ${save}`,
      line: [
        { text: `  ${w.label}   `, style: { fg: "text" } },
        {
          text: value === undefined ? "not set" : `${value}%`,
          style: { fg: value === undefined ? "textMute" : "textDim" },
        },
      ],
    });
  });
  if (view.id) {
    const text = view.confirm ? `  delete ${title}?   y/n` : "  delete pool";
    rows.push(
      { line: [] },
      {
        id: `pool.item.${first + WINDOWS.length}`,
        act: { kind: "keys" },
        hint: "enter - invite someone new",
        line: [{ text: `  ${glyphs.plus} invite`, style: { fg: "text" } }],
      },
      {
        id: `pool.item.${first + WINDOWS.length + 1}`,
        act: { kind: "keys" },
        hint: "enter - delete",
        line: [{ text, style: { fg: view.confirm ? "warn" : "text" } }],
      },
    );
  }
  return rows;
}

/** The id of the selected row on the page. */
export function poolSelected(view: PoolView): string {
  return view.naming ? "pool.name" : `pool.item.${view.selected}`;
}

/** /share's people: a share changed when asked, then the devices and the shares read again. */
export async function sharesRequest(state: State, c: Connection, effect: Extract<Effect, { kind: "shares" }>) {
  try {
    if (effect.request) {
      state.shares = (await c.request(effect.request)).shares;
      const who = state.people?.find((d) => d.id === effect.request!.device)?.name ?? "them";
      const what = effect.request.folder ? "folder" : "session";
      notice(
        state,
        effect.request.on ? `${what} shared with ${who}` : `${what} not shared with ${who}`,
        "textDim",
        3000,
      );
    }
    state.people = (await c.request({ type: "list_devices" })).devices;
    state.shares = (await c.request({ type: "list_shares" })).shares;
  } catch (error) {
    notice(state, (error as Error).message, "warn", 8000);
  }
}

/** Makes the session's link and copies it, or turns it off. */
async function linkRequest(state: State, c: Connection, request: Extract<RequestBody, { type: "share_link" }>) {
  const { link } = await c.request(request);
  if (!link) return notice(state, "link off", "textDim", 3000);
  state.toCopy = linkUrl(link);
  notice(state, "link copied", "textDim", 3000);
}

/** Runs a pool request, then reads them all again. */
export async function poolRequest(state: State, c: Connection, effect: Extract<Effect, { kind: "pool" }>) {
  try {
    if (effect.request.type === "share_link") return await linkRequest(state, c, effect.request);
    if (effect.request.type !== "list_pools") await c.request(effect.request);
    if (effect.request.type === "share_session") {
      const pool = effect.request.pool;
      const name = [...(state.pools ?? []), ...(state.myPools ?? [])].find((p) => p.id === pool)?.name;
      notice(state, name ? `shared with ${name}` : "not shared", "textDim", 3000);
    }
    // Only the computer that runs the agents lists every pool: a guest hears of its own by push.
    if (state.local) state.pools = (await c.request({ type: "list_pools" })).pools;
    if (effect.request.type === "set_pool") notice(state, "pool saved", "textDim", 3000);
    if (effect.request.type === "delete_pool") notice(state, "pool deleted", "textDim", 3000);
  } catch (error) {
    notice(state, (error as Error).message, "warn", 8000);
  }
}
