// The MCP servers Claude Code itself runs with in a folder on this machine (kb/host-mcp.md).
import { type McpServerStatus, type Query, query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeProgram } from "../claude-program.ts";
import type { McpServerInfo } from "../protocol.ts";
import { printable } from "../wire/text.ts";
import { claudeEnv, createInbox } from "./claude.ts";
import type { McpAsk } from "./driver.ts";
import type { ProfileSpec } from "./profiles.ts";

/** How long a process started only to ask waits for its servers. Its answer is final: it ends with it. */
export const SETTLE_MS = 10_000;

/** What of a running Claude Code this uses. */
export type McpQuery = Pick<Query, "mcpServerStatus" | "toggleMcpServer">;

const STATES: Record<McpServerStatus["status"], McpServerInfo["state"]> = {
  connected: "on",
  pending: "starting",
  disabled: "off",
  failed: "failed",
  "needs-auth": "sign in",
};

function infoOf(s: McpServerStatus): McpServerInfo {
  const type = s.config?.type;
  const scope = s.source ?? s.scope;
  return {
    name: printable(s.name, 100),
    transport: type === "stdio" || type === "sse" || type === undefined ? (type ?? "stdio") : "http",
    state: STATES[s.status] ?? "failed",
    tools: s.tools?.length ?? 0,
    scope: printable(scope ?? "", 40),
    ...(s.error ? { error: printable(s.error, 200) } : {}),
  };
}

/** wisp's own tools are no server of the person's. */
const listed = async (q: McpQuery) =>
  (await q.mcpServerStatus()).filter((s) => s.config?.type !== "sdk" && s.source !== "sdk").map(infoOf);

/** Lists the servers of a running Claude Code, one turned on or off first. */
export async function askMcp(q: McpQuery, ask: McpAsk): Promise<McpServerInfo[]> {
  if (ask.action !== "list") {
    const known = await listed(q);
    if (!known.some((s) => s.name === ask.server)) throw new Error(`no MCP server is named ${ask.server}`);
    // Turning one on throws when it does not start. The list says why.
    await q.toggleMcpServer(ask.server!, ask.action === "on").catch(() => {});
  }
  return listed(q);
}

/** The same without a session's process: one is started in `cwd` to ask, with no model turn. */
export async function probeMcp(
  at: { profile: ProfileSpec; cwd: string; keepApiKey: boolean },
  ask: McpAsk,
  settleMs = SETTLE_MS,
  start = query,
): Promise<McpServerInfo[]> {
  const inbox = createInbox<SDKUserMessage>();
  const q = start({
    prompt: inbox,
    options: {
      cwd: at.cwd,
      env: claudeEnv(at.keepApiKey, at.profile.dir),
      pathToClaudeCodeExecutable: claudeProgram(),
    },
  });
  try {
    let servers = await askMcp(q, ask);
    for (const end = Date.now() + settleMs; Date.now() < end; servers = await listed(q)) {
      if (!servers.some((s) => s.state === "starting")) break;
      await Bun.sleep(100);
    }
    const late = `not connected after ${Math.round(settleMs / 1000)} s`;
    return servers.map((s) => (s.state === "starting" ? { ...s, state: "failed" as const, error: late } : s));
  } finally {
    inbox.end();
    q.close();
  }
}
