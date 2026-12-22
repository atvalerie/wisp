import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { signInCommand } from "../claude-program.ts";
import type { Profile } from "../protocol.ts";

/**
 * A Claude Code config folder the owner signed into themselves (`CLAUDE_CONFIG_DIR=<dir> claude`).
 * `default` has no `dir`: the agent keeps whatever the core's environment gives it.
 */
export type ProfileSpec = { id: string; dir?: string; label?: string };

export const DEFAULT_PROFILE = "default";

/** `[profiles.<name>] dir` and the switching settings of `[agent]`. Problems are named, never thrown. */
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
      const { dir, label } =
        typeof value === "object" && value !== null ? (value as { dir?: unknown; label?: unknown }) : {};
      let named: { label?: string } | undefined = {};
      if (label !== undefined) named = typeof label === "string" && label ? { label } : undefined;
      if (!named) problems.push(`profiles.${id}.label should be text`);
      if (id === DEFAULT_PROFILE) {
        if (dir !== undefined) problems.push("profiles.default takes only a label: its folder is Claude Code's own");
        Object.assign(profiles[0]!, named ?? {});
      } else if (typeof dir !== "string" || !dir) {
        problems.push(`profiles.${id} needs dir, a path`);
      } else {
        const home = dir === "~" || dir.startsWith("~/");
        profiles.push({ id, dir: home ? join(env.HOME || homedir(), dir.slice(1)) : dir, ...named });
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

/** The profiles as a face sees them. A folder that does not exist makes its profile unavailable. */
export function profileList(specs: ProfileSpec[]): Profile[] {
  return specs.map(({ id, dir, label }) => {
    const named = label ? { label } : {};
    if (!dir) return { id, ...named, available: true };
    if (isDir(dir)) return { id, dir, ...named, available: true };
    return {
      id,
      dir,
      ...named,
      available: false,
      reason: `${dir} does not exist. Sign in with: ${signInCommand(dir)}`,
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
