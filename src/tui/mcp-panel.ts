// `/mcp`: this computer's own MCP servers, for the sessions that run on it (kb/worker-mcp.md). Where
// the core runs they are the agent's own (kb/host-mcp.md, kb/codex-mcp.md).
// Listed and turned on or off through the core, which answers only for the device's own computer.
// Added and removed here, in this computer's wisp config: env and header values never leave it.
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENT_NAMES } from "../client/accounts.ts";
import type { Connection } from "../client/connection.ts";
import { clientFolder } from "../client/identity.ts";
import { shortPath } from "../client/places.ts";
import type { McpServerInfo } from "../protocol.ts";
import { addServer, configNames, removeServer } from "../worker/mcp-edit.ts";
import type { Key } from "./keys.ts";
import { formKey, newForm } from "./mcp-form.ts";
import { openPanel } from "./panel.ts";
import { ownWorker } from "./reach.ts";
import { type Effect, notice, openAgent, openView, type State } from "./state.ts";
import type { PanelRow } from "./types.ts";

export type McpEffect = Extract<Effect, { kind: "mcp" }>;

/** How often an open panel asks again, so a server that starts or fails shows it. */
export const MCP_REFRESH_MS = 2000;

/** The same where the core runs: the agent's own servers. */
export const coreMcpNone = (backend: string) => `none: ${backend} mcp add NAME -- COMMAND adds one`;

export const MCP_NONE = "none: .mcp.json in a lent folder, or [mcp.NAME] in the wisp config   a - add";

/** This computer's wisp config, which the servers it lends read `[mcp]` from. */
export const mcpConfig = () => join(clientFolder(), "config.toml");

/** Opens the panel where the core runs and at a computer that lends folders. Elsewhere one short notice. */
export function openMcp(state: State, effects: Effect[]) {
  if (!ownWorker(state)) {
    if (state.local) return openCoreMcp(state, effects);
    return notice(state, "this computer lends no folder now", "warn", 6000);
  }
  openPanel(state, "mcp", effects);
  state.panel!.title = "MCP servers   a - add";
  state.panel!.mcp = { config: [] };
  effects.push({ kind: "mcp", action: "list" });
}

/** The agent's own servers for the session on screen, or for a new one in the folder picked. */
function openCoreMcp(state: State, effects: Effect[]) {
  const session = state.open !== undefined && !openView(state)?.transcript.worker ? state.open : undefined;
  const elsewhere = state.open !== undefined || state.newWorker !== undefined;
  openPanel(state, "mcp", effects);
  const backend = openAgent(state)?.backend ?? "claude";
  state.panel!.title = `MCP servers of ${AGENT_NAMES[backend] ?? "Claude Code"}`;
  state.panel!.mcp = {
    core: session !== undefined ? { session } : { cwd: elsewhere ? state.cwd : state.newCwd },
    backend,
    config: [],
  };
  effects.push({ kind: "mcp", action: "list" });
}

const SCOPES: Record<string, string> = {
  user: "yours, in every folder",
  local: "yours, in this folder",
  project: ".mcp.json",
  claudeai: "claude.ai",
};

/** The agent's own servers. Enter turns one on or off in this folder, as Claude Code's own /mcp does. */
export function coreMcpRows(servers: McpServerInfo[], backend = "claude"): PanelRow[] {
  return servers.map((s) => {
    const row = mcpRows([{ ...s, folder: "" }])[0]!;
    const tools = s.state === "on" ? `   ${s.tools} tool${s.tools === 1 ? "" : "s"}` : "";
    const known = SCOPES[s.scope ?? ""] ?? s.scope ?? "";
    if (s.state === "sign in") {
      row.detail = backend === "codex" ? `sign in: codex mcp login ${s.name}` : "sign in: run claude here, then /mcp";
    }
    return { ...row, description: `${known}${tools}` };
  });
}

function stateWords(s: McpServerInfo): string {
  if (s.state === "failed") return `failed${s.error ? `: ${s.error}` : ""}`;
  return s.state;
}

/** A config server is always on: its key removes it. A folder's turns on and off. */
export function mcpRows(servers: McpServerInfo[], home = homedir(), confirm?: string): PanelRow[] {
  return servers.map((s) => {
    const from = s.folder ? `${shortPath(s.folder, home)}/.mcp.json` : "wisp config";
    const tools = s.state === "on" ? `   ${s.tools} tool${s.tools === 1 ? "" : "s"}` : "";
    const on = s.state === "on" || s.state === "starting";
    let detail = on ? "enter - turn off" : "enter - turn on";
    if (s.folder === undefined) detail = confirm === s.name ? "remove?   y/n" : "x - remove";
    return {
      id: s.name,
      label: s.name,
      description: `${from}${tools}`,
      tags: [stateWords(s)],
      detail,
      ...(on ? { current: true } : {}),
    };
  });
}

/** Enter on a folder's row: on turns off, the rest turn on. A config row has no enter. */
export function mcpChoose(state: State, row: PanelRow, effects: Effect[]) {
  if (state.panel?.mcp?.config.includes(row.id)) return;
  effects.push({ kind: "mcp", action: row.current ? "off" : "on", server: row.id });
}

/** The panel's own keys: the form while it is open, `a` to add, `x` and then `y` to remove. */
export function mcpKey(state: State, key: Key, effects: Effect[]): boolean {
  const panel = state.panel!;
  const at = panel.mcp!;
  if (at.form) {
    formKey(
      state,
      key,
      (panel.rows ?? []).map((r) => r.id),
      effects,
    );
    return true;
  }
  const row = panel.rows?.[panel.selected];
  if (at.confirm) {
    const name = at.confirm;
    at.confirm = undefined;
    if (key.text === "y") effects.push({ kind: "mcp", action: "remove", server: name });
    if (panel.rows) panel.rows = panel.rows.map((r) => (r.id === name ? { ...r, detail: "x - remove" } : r));
    return true;
  }
  if (key.ctrl || key.alt || key.super || at.core) return false;
  if (key.text === "a") {
    at.form = newForm();
    return true;
  }
  if (key.text === "x" && row && at.config.includes(row.id)) {
    at.confirm = row.id;
    row.detail = "remove?   y/n";
    return true;
  }
  return key.text === "x";
}

/** Writes an add or a removal here, then asks the core for the list, and again while the panel is open. */
export async function mcpRequest(
  state: State,
  c: Connection,
  effect: McpEffect,
  changed: () => void,
  config = mcpConfig(),
) {
  try {
    let action = effect.action;
    if (action === "add" || action === "remove") {
      const problem =
        action === "add" ? addServer(config, effect.server!, effect.def!) : removeServer(config, effect.server!);
      if (problem) notice(state, problem, "warn", 8000);
      else notice(state, `${effect.server} ${action === "add" ? "added" : "removed"}`, "success", 4000);
      action = "list";
    }
    const core = state.panel?.mcp?.core;
    const { servers } = await c.request({
      ...(core ? { type: "core_mcp", ...core } : { type: "worker_mcp" }),
      action,
      ...(action !== "list" && effect.server ? { server: effect.server } : {}),
    });
    const panel = state.panel;
    if (panel?.kind !== "mcp" || !panel.mcp) return;
    const at = panel.rows?.[panel.selected]?.id;
    panel.mcp.config = configNames(config);
    panel.rows = panel.mcp.core
      ? coreMcpRows(servers, panel.mcp.backend)
      : mcpRows(servers, homedir(), panel.mcp.confirm);
    panel.selected = Math.max(
      0,
      panel.rows.findIndex((r) => r.id === at),
    );
  } catch (error) {
    if (state.panel?.kind === "mcp" && !state.panel.rows) state.panel.rows = [];
    notice(state, (error as Error).message, "warn", 6000);
  }
  changed();
  // The agent is asked again only while a server starts: with no session each ask starts a process.
  const rows = state.panel?.mcp?.core && state.panel.rows;
  if (rows ? !rows.some((r) => r.tags?.includes("starting")) : effect.action !== "list") return;
  setTimeout(() => {
    if (state.panel?.kind === "mcp") void mcpRequest(state, c, { kind: "mcp", action: "list" }, changed, config);
  }, MCP_REFRESH_MS).unref?.();
}
