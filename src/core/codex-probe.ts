// What Codex tells of a profile without a model turn: its account, models, skills, limits and MCP
// servers. A running session's process is asked when there is one (kb/codex-app-server.md).
import { homedir } from "node:os";
import type { Account, McpServerInfo, ModelOption } from "../protocol.ts";
import { printable } from "../wire/text.ts";
import { codexEnv, codexHome } from "./codex-env.ts";
import { codexWindows } from "./codex-limits.ts";
import { type CodexLink, openLink, type StartTransport, unknownMethod } from "./codex-link.ts";
import type { CodexAccount, CodexConfig, CodexModel, RateLimits, Skill } from "./codex-types.ts";
import type { Baseline, McpAsk, UsageAnswer } from "./driver.ts";
import type { ProfileSpec } from "./profiles.ts";

export type ProbeOptions = {
  keepApiKey: boolean;
  /** Tests give their own Codex. */
  start?: StartTransport;
};

/** Running Codex processes by config folder, so an account can be asked of one already up. */
const running = new Map<string, Set<CodexLink>>();
/** Model and skill lists by profile folder and working folder, shared by every driver of the core. */
const kept = new Map<string, Promise<Lists>>();

export type Lists = { models: CodexModel[]; skills: Skill[] };

export function codexUp(home: string, link: CodexLink) {
  running.set(home, (running.get(home) ?? new Set()).add(link));
}

export function codexDown(home: string, link: CodexLink) {
  running.get(home)?.delete(link);
}

async function withLink<T>(
  profile: ProfileSpec,
  o: ProbeOptions,
  use: (link: CodexLink) => Promise<T>,
  cwd = homedir(),
) {
  const up = running.get(codexHome(profile.dir))?.values().next().value;
  if (up) return use(up);
  const link = openLink({
    env: codexEnv(o.keepApiKey, profile.dir),
    cwd,
    ...(o.start ? { start: o.start } : {}),
  });
  try {
    return await use(link);
  } finally {
    link.close();
  }
}

export type AccountAnswer = { account: CodexAccount | null; requiresOpenaiAuth: boolean };

export const askAccount = (link: CodexLink) => link.request<AccountAnswer>("account/read", { refreshToken: false });

/** What Codex reports as signed in under a profile. */
export async function codexAccount(profile: ProfileSpec, o: ProbeOptions): Promise<Account | undefined> {
  const answer = await withLink(profile, o, askAccount);
  return accountOf(answer);
}

export function accountOf({ account, requiresOpenaiAuth }: AccountAnswer): Account | undefined {
  // Another model provider of the person's own config needs no account of OpenAI's.
  if (!account) return requiresOpenaiAuth ? undefined : { provider: "custom" };
  if (account.type !== "chatgpt") return { provider: account.type };
  const { email, planType, workspaceName } = account as Extract<CodexAccount, { type: "chatgpt" }>;
  return {
    ...(email ? { email } : {}),
    ...(workspaceName ? { organization: workspaceName } : {}),
    ...(planType ? { plan: planType } : {}),
    provider: "chatgpt",
  };
}

/** Drops what is kept for a profile's folder, so the next ask starts a fresh probe. */
export function codexForget(profile: ProfileSpec) {
  const home = codexHome(profile.dir);
  for (const key of [...kept.keys()]) {
    if ((JSON.parse(key) as string[])[0] === home) kept.delete(key);
  }
}

export async function askModels(link: CodexLink): Promise<CodexModel[]> {
  const { data } = await link.request<{ data: CodexModel[] }>("model/list", {});
  return data.filter((m) => !m.hidden);
}

export async function askSkills(link: CodexLink, cwd: string): Promise<Skill[]> {
  const { data } = await link.request<{ data: { skills: Skill[] }[] }>("skills/list", { cwds: [cwd] });
  return (data[0]?.skills ?? []).filter((s) => s.enabled);
}

/** The models and the folder's skills, asked once for each folder. */
export function codexLists(profile: ProfileSpec, cwd: string, o: ProbeOptions): Promise<Lists> {
  const key = JSON.stringify([codexHome(profile.dir), cwd]);
  const known = kept.get(key);
  if (known) return known;
  const asked = withLink(profile, o, async (link) => ({
    // A gateway's models are Nexus's, and Codex would run the key export to list its own.
    models: profile.gateway ? [] : await askModels(link),
    skills: await askSkills(link, cwd).catch(() => []),
  }));
  kept.set(key, asked);
  asked.catch(() => kept.delete(key));
  return asked;
}

export function codexModel(m: CodexModel): ModelOption {
  return {
    id: m.model,
    name: m.displayName,
    description: m.description,
    efforts: m.supportedReasoningEfforts.map((e) => e.reasoningEffort),
  };
}

export const askConfig = async (link: CodexLink, cwd: string) =>
  (await link.request<{ config: CodexConfig & { model?: string | null } }>("config/read", { cwd })).config;

/** What Codex runs with under a profile when nothing is chosen: the config's own model, else its default. */
export async function codexBaseline(profile: ProfileSpec, o: ProbeOptions): Promise<Baseline | undefined> {
  const { models } = await codexLists(profile, homedir(), o);
  const config = await withLink(profile, o, (link) => askConfig(link, homedir())).catch(() => undefined);
  const model = config?.model ?? (models.find((m) => m.isDefault) ?? models[0])?.model;
  if (!model) return undefined;
  return { models: models.map((m) => ({ id: m.model, name: m.displayName })), model };
}

/** Asks for a profile's plan limits (kb/codex-limits.md). An API key has none. */
export function codexUsage(profile: ProfileSpec, o: ProbeOptions): Promise<UsageAnswer> {
  return withLink(profile, o, async (link): Promise<UsageAnswer> => {
    const { account } = await askAccount(link);
    if (account?.type !== "chatgpt") return { nothing: true };
    try {
      const answer = await link.request<{
        rateLimits: RateLimits;
        rateLimitsByLimitId?: Record<string, RateLimits | undefined> | null;
      }>("account/rateLimits/read");
      const windows = codexWindows(answer.rateLimits, answer.rateLimitsByLimitId ?? {});
      return windows.length ? { windows } : { nothing: true };
    } catch (error) {
      if (unknownMethod(error)) return { unsupported: true };
      throw error;
    }
  });
}

type ServerStatus = {
  name: string;
  runtimeStatus: string | null;
  httpUrl?: string | null;
  httpOrigin?: string | null;
  tools: Record<string, unknown>;
  toolsError: string | null;
  authStatus: string;
};

const STATES: Record<string, McpServerInfo["state"]> = {
  connected: "on",
  starting: "starting",
  notStarted: "starting",
  disabled: "off",
  authenticationRequired: "sign in",
};

function serverInfo(s: ServerStatus): McpServerInfo {
  const signIn = s.authStatus === "notLoggedIn";
  // With no thread nothing runs, and the tools come from a connection made to ask.
  const asked = s.toolsError ? "failed" : "on";
  const state = signIn ? "sign in" : s.runtimeStatus ? (STATES[s.runtimeStatus] ?? "failed") : asked;
  return {
    name: printable(s.name, 100),
    transport: s.httpUrl || s.httpOrigin ? "http" : "stdio",
    state,
    tools: Object.keys(s.tools ?? {}).length,
    scope: "",
    ...(s.toolsError ? { error: printable(s.toolsError, 200) } : {}),
  };
}

const SETTLE_MS = 10_000;

/** Codex's own MCP servers, one turned on or off first in the person's Codex config (kb/codex-mcp.md). */
export async function askCodexMcp(
  link: CodexLink,
  cwd: string,
  ask: McpAsk,
  threadId?: string,
): Promise<McpServerInfo[]> {
  const names = async () => Object.entries((await askConfig(link, cwd)).mcp_servers ?? {});
  if (ask.action !== "list") {
    if (!(await names()).some(([name]) => name === ask.server)) throw new Error(`no MCP server is named ${ask.server}`);
    await link.request("config/value/write", {
      keyPath: `mcp_servers.${/^[\w-]+$/.test(ask.server!) ? ask.server : JSON.stringify(ask.server)}.enabled`,
      value: ask.action === "on",
      mergeStrategy: "upsert",
    });
    await link.request("config/mcpServer/reload");
  }
  const list = async () =>
    (
      await link.request<{ data: ServerStatus[] }>("mcpServerStatus/list", {
        detail: "toolsAndAuthOnly",
        ...(threadId ? { threadId } : {}),
      })
    ).data.map(serverInfo);
  let servers = await list();
  for (const end = Date.now() + SETTLE_MS; Date.now() < end; servers = await list()) {
    if (!servers.some((s) => s.state === "starting")) break;
    await Bun.sleep(200);
  }
  // A server turned off in the config is left out of Codex's own list.
  for (const [name, config] of await names()) {
    if ((config as { enabled?: unknown })?.enabled !== false) continue;
    const off = { name: printable(name, 100), state: "off" as const, tools: 0, scope: "" };
    const at = servers.findIndex((s) => s.name === off.name);
    const url = typeof (config as { url?: unknown }).url === "string";
    if (at === -1) servers.push({ ...off, transport: url ? "http" : "stdio" });
    else servers[at] = { ...servers[at]!, ...off };
  }
  return servers;
}

export const codexMcp = (profile: ProfileSpec, cwd: string, ask: McpAsk, o: ProbeOptions) =>
  withLink(profile, o, (link) => askCodexMcp(link, cwd, ask), cwd);
