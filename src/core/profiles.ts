import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { signInCommand } from "../claude-program.ts";
import { codexSignIn } from "../codex-program.ts";
import type { Profile } from "../protocol.ts";
import { adoptTranscript, profileOwner } from "./claude-owner.ts";
import { gatewayProblem, gatewaySignIn } from "./gateway.ts";

/**
 * A config folder of an agent the owner signed into themselves (`CLAUDE_CONFIG_DIR=<dir> claude`).
 * Without `dir`, as `default` is, the agent keeps whatever the core's environment gives it.
 * `agent`: which one runs on it, Claude Code when absent (kb/profile-agent.md).
 */
export type ProfileSpec = { id: string; dir?: string; label?: string; agent?: Backend; gateway?: Gateway };

/**
 * An agent pointed at another provider's API through a folder wisp writes itself (kb/nexus-gateway.md).
 * `model`: the provider's model id. `home`: a Nexus home of another account, passed as `--home`.
 */
export type Gateway = { kind: "nexus"; model: string; home?: string };

export const GATEWAYS = ["nexus"] as const;

/** The agents wisp runs, by the name `[profiles.<name>] agent` and `agent_added` give them. */
export const BACKENDS = ["claude", "codex"] as const;
export type Backend = (typeof BACKENDS)[number];

export const isBackend = (name: unknown): name is Backend => BACKENDS.includes(name as Backend);

export const backendOf = (profile: ProfileSpec | undefined): Backend => profile?.agent ?? "claude";

export const DEFAULT_PROFILE = "default";

/** `[profiles.<name>]` and the switching settings of `[agent]`. Problems are named, never thrown. */
export function readProfiles(
  path: string,
  env: Record<string, string | undefined> = process.env,
): { profiles: ProfileSpec[]; switchOnLimit: boolean; switchOrder?: string[]; problems: string[] } {
  const profiles: ProfileSpec[] = [{ id: DEFAULT_PROFILE }];
  const problems: string[] = [];
  const out = { profiles, switchOnLimit: false, switchOrder: undefined as string[] | undefined, problems };
  if (!existsSync(path)) return out;
  let raw: Record<string, unknown>;
  try {
    raw = Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  } catch {
    return out;
  }
  const table = raw.profiles;
  if (table !== undefined && (typeof table !== "object" || table === null || Array.isArray(table))) {
    problems.push("profiles should be a table");
  } else {
    for (const [id, value] of Object.entries((table ?? {}) as Record<string, unknown>)) {
      const { dir, label, agent, gateway, model, home } =
        typeof value === "object" && value !== null
          ? (value as {
              dir?: unknown;
              label?: unknown;
              agent?: unknown;
              gateway?: unknown;
              model?: unknown;
              home?: unknown;
            })
          : {};
      let named: { label?: string } | undefined = {};
      if (label !== undefined) named = typeof label === "string" && label ? { label } : undefined;
      if (!named) problems.push(`profiles.${id}.label should be text`);
      if (id === DEFAULT_PROFILE) {
        if ([dir, agent, gateway, model, home].some((v) => v !== undefined)) {
          problems.push("profiles.default takes only a label: it is Claude Code with its own folder");
        }
        Object.assign(profiles[0]!, named ?? {});
      } else if (agent !== undefined && !isBackend(agent)) {
        problems.push(`profiles.${id}.agent should be one of ${BACKENDS.join(" ")}`);
      } else if (gateway !== undefined) {
        const read = readGateway(id, { dir, gateway, model, home, agent }, env);
        if (typeof read === "string") problems.push(read);
        else profiles.push({ id, ...named, ...(agent === "codex" ? { agent } : {}), gateway: read });
      } else if (model !== undefined || home !== undefined) {
        problems.push(`profiles.${id} takes model and home only with a gateway`);
      } else if (agent === "codex" && dir === undefined) {
        profiles.push({ id, agent, ...named });
      } else if (typeof dir !== "string" || !dir) {
        problems.push(`profiles.${id} needs dir, a path`);
      } else {
        profiles.push({
          id,
          dir: expandHome(dir, env),
          ...named,
          ...(agent === "codex" ? { agent } : {}),
        });
      }
    }
  }
  const agent = raw.agent;
  if (typeof agent === "object" && agent !== null) {
    const { switchOnLimit, switchOrder } = agent as { switchOnLimit?: unknown; switchOrder?: unknown };
    if (switchOnLimit !== undefined) {
      if (typeof switchOnLimit === "boolean") out.switchOnLimit = switchOnLimit;
      else problems.push("agent.switchOnLimit should be true or false");
    }
    if (switchOrder !== undefined) {
      const known = (id: unknown) => typeof id === "string" && profiles.some((p) => p.id === id);
      if (Array.isArray(switchOrder) && switchOrder.every(known)) out.switchOrder = switchOrder as string[];
      else problems.push("agent.switchOrder should list profile names");
    }
  }
  return out;
}

const expandHome = (dir: string, env: Record<string, string | undefined>) =>
  dir === "~" || dir.startsWith("~/") ? join(env.HOME || homedir(), dir.slice(1)) : dir;

/** A gateway profile's table, or why it cannot be used. */
function readGateway(
  id: string,
  t: { dir: unknown; gateway: unknown; model: unknown; home: unknown; agent: unknown },
  env: Record<string, string | undefined>,
): Gateway | string {
  if (!GATEWAYS.includes(t.gateway as Gateway["kind"]))
    return `profiles.${id}.gateway should be one of ${GATEWAYS.join(" ")}`;
  if (t.dir !== undefined) return `profiles.${id} takes no dir with a gateway: wisp keeps its folder`;
  if (t.model !== undefined && (typeof t.model !== "string" || !t.model))
    return `profiles.${id}.model should be a model id`;
  if (t.home !== undefined && (typeof t.home !== "string" || !t.home)) return `profiles.${id}.home should be a path`;
  const model = (t.model as string | undefined) ?? "auto";
  // Codex's Responses requests break MiniMax's chat template (Nexus refuses the pair too).
  if (t.agent === "codex" && /^minimax-/.test(model)) return `profiles.${id}.model ${model} does not work with Codex`;
  return { kind: "nexus", model, ...(t.home ? { home: expandHome(t.home as string, env) } : {}) };
}

/**
 * The profiles as a face sees them. A folder that does not exist makes its profile unavailable, and a
 * gateway profile is unavailable while its gateway is missing or signed out.
 */
export function profileList(specs: ProfileSpec[]): Profile[] {
  return specs.map((spec) => {
    const { id, dir, label, agent, gateway } = spec;
    const named = { ...(label ? { label } : {}), ...(agent && agent !== "claude" ? { backend: agent } : {}) };
    if (gateway) {
      const problem = gatewayProblem(spec);
      const about = { id, ...(dir ? { dir } : {}), ...named, gateway: gateway.kind, signIn: gatewaySignIn(spec) };
      return problem ? { ...about, available: false, reason: problem } : { ...about, available: true };
    }
    if (!dir) return { id, ...named, available: true };
    if (isDir(dir)) return { id, dir, ...named, available: true };
    return {
      id,
      dir,
      ...named,
      available: false,
      reason: `${dir} does not exist. Sign in with: ${agent === "codex" ? codexSignIn(dir) : signInCommand(dir)}`,
    };
  });
}

/**
 * Copies one conversation of Claude Code from one config folder to another, so it can be resumed
 * there. Nothing else in either folder is read or written. Returns why it could not.
 */
export function carryConversation(from: string, to: string, id: string): string | undefined {
  if (!isDir(to)) return `${to} does not exist`;
  if (!/^[\w-]+$/.test(id)) return `the conversation ${id} was not found in ${from}`;
  const projects = join(from, "projects");
  let names: string[] = [];
  try {
    names = readdirSync(projects);
  } catch {}
  const project = names.find((name) => existsSync(join(projects, name, `${id}.jsonl`)));
  if (!project) return `the conversation ${id} was not found in ${from}`;
  try {
    const target = join(to, "projects", project);
    mkdirSync(target, { recursive: true, mode: 0o700 });
    cpSync(join(projects, project, `${id}.jsonl`), join(target, `${id}.jsonl`));
    // Another account's transcript is one Claude Code refuses to resume (kb/claude-owner.md).
    const owner = profileOwner(to, join(target, `${id}.jsonl`));
    if (owner) adoptTranscript(join(target, `${id}.jsonl`), owner);
    if (isDir(join(projects, project, id))) {
      cpSync(join(projects, project, id), join(target, id), { recursive: true });
    }
  } catch (error) {
    return `copying the conversation failed: ${(error as Error).message}`;
  }
  return undefined;
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}
