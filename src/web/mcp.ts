// /mcp on the page: the agent's own MCP servers where the core runs, turned on or off for the open
// session, as Claude Code's own /mcp does. Only the owner's own devices see them (kb/owner-devices.md).
import { AGENT_NAMES } from "../client/accounts.ts";
import type { McpServerInfo } from "../protocol.ts";
import type { Deps } from "./actions.ts";
import { agentOf } from "./sheets.ts";
import type { Sheet } from "./state.ts";

const SCOPES: Record<string, string> = {
  user: "yours, in every folder",
  local: "yours, in this folder",
  project: ".mcp.json",
  claudeai: "claude.ai",
};

export function mcpOptions(servers: McpServerInfo[], backend: string): Sheet["options"] {
  if (!servers.length) return [{ id: "", label: `none: ${backend} mcp add NAME -- COMMAND adds one`, disabled: true }];
  return servers.map((s) => {
    const tools = s.state === "on" ? `   ${s.tools} tool${s.tools === 1 ? "" : "s"}` : "";
    const where = SCOPES[s.scope ?? ""] ?? s.scope ?? "";
    const signIn = backend === "codex" ? `codex mcp login ${s.name}` : "run claude there, then /mcp";
    const why =
      s.state === "sign in" ? `   sign in: ${signIn}` : s.state === "failed" && s.error ? `   ${s.error}` : "";
    return { id: s.name, label: `${s.name}   ${s.state}`, detail: `${where}${tools}${why}`, current: s.state === "on" };
  });
}

export async function openMcp(d: Deps, server?: { name: string; on: boolean }) {
  const { state, link } = d;
  const session = state.open;
  if (!session) return;
  const backend = agentOf(state)?.backend ?? "claude";
  const ask = server
    ? { action: server.on ? ("on" as const) : ("off" as const), server: server.name }
    : { action: "list" as const };
  const got = await link.request({ type: "core_mcp", session, ...ask });
  if (!got || state.open !== session) return;
  state.sheet = {
    title: `MCP servers of ${AGENT_NAMES[backend] ?? "Claude Code"}`,
    kind: "mcp",
    options: mcpOptions(got.servers, backend),
    session,
  };
  d.changed();
}

/** A server picked turns off when on, and on otherwise. */
export function pickMcp(d: Deps, id: string) {
  const row = d.state.sheet?.options.find((o) => o.id === id);
  if (!row || !id) return;
  return openMcp(d, { name: id, on: !row.current });
}
