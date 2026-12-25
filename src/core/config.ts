import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, win32 } from "node:path";
import { DEFAULT_RELAY, RELAY_OFF, relayUrlProblem } from "../wire/relay.ts";
import type { AgentChoice } from "./driver.ts";
import { type ProfileSpec, readProfiles } from "./profiles.ts";

/** The file the faces read their settings from. The core reads its `[agent]` and `[profiles]` tables. */
export function configPath(env = process.env, platform: string = process.platform): string {
  if (platform === "win32" && !env.XDG_CONFIG_HOME) {
    return win32.join(env.APPDATA || win32.join(homedir(), "AppData", "Roaming"), "wisp", "config.toml");
  }
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "wisp", "config.toml");
}

/**
 * Model, effort, mode and profile for new sessions, from `[agent]`. Anything it cannot use is left
 * out and named in `problems`, so the backend's own defaults apply instead.
 */
export function agentDefaults(path: string, allowBypass: boolean): { defaults: AgentChoice; problems: string[] } {
  const problems: string[] = [];
  const defaults: AgentChoice = {};
  if (!existsSync(path)) return { defaults, problems };
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(readFileSync(path, "utf8"));
  } catch (error) {
    return { defaults, problems: [`${path} could not be read (${(error as Error).message})`] };
  }
  const table = (raw as Record<string, unknown>).agent;
  if (table === undefined) return { defaults, problems };
  if (typeof table !== "object" || table === null || Array.isArray(table)) {
    return { defaults, problems: ["agent should be a table"] };
  }
  // switchOnLimit and switchOrder are read with the profiles, limitsEvery, idleCompact and messageCap by
  // readConfig and subagentSummaries by promptAppend. Only their problems are named here.
  for (const [key, value] of Object.entries(table)) {
    if (key === "switchOnLimit" || key === "switchOrder") continue;
    if (key === "limitsEvery") {
      const problem = limitsEveryProblem(value);
      if (problem) problems.push(problem);
      continue;
    }
    if (key === "messageCap") {
      const problem = messageCapProblem(value);
      if (problem) problems.push(problem);
      continue;
    }
    if (key === "subagentSummaries") {
      if (typeof value !== "boolean") problems.push("agent.subagentSummaries should be true or false");
      continue;
    }
    if (key === "idleCompact") {
      const problem = idleCompactProblem(value);
      if (problem) problems.push(problem);
      continue;
    }
    if (key !== "model" && key !== "effort" && key !== "mode" && key !== "profile") {
      problems.push(`unknown key agent.${key}`);
    } else if (typeof value !== "string" || !value) {
      problems.push(`agent.${key} should be a name`);
    } else if (key === "mode" && value === "bypassPermissions" && !allowBypass) {
      problems.push("agent.mode bypassPermissions needs [core] yolo = true");
    } else {
      defaults[key] = value;
    }
  }
  return { defaults, problems };
}

export type CoreConfig = {
  defaults: AgentChoice;
  profiles: ProfileSpec[];
  switchOnLimit: boolean;
  switchOrder?: string[];
  /** `[agent] limitsEvery`: minutes between asks for every profile's limits, 0 for none. */
  limitsEvery: number;
  /** `[agent] idleCompact`: the context in tokens at which an idle session compacts. Absent: off. */
  idleCompact?: number;
  /** `[agent] messageCap`: messages between two sessions before they wait for a person. */
  messageCap?: number;
  /** `[remote]`: the encrypted listener, off without `listen`. */
  remote: RemoteConfig;
  files: FilesConfig;
  problems: string[];
};

/** `[files]`: files other computers send to this one (kb/file-transfers.md). */
export type FilesConfig = {
  /** Where they land, `~/wisp-inbox` by default, in a folder per sending computer. */
  inbox?: string;
  /** Computers whose files are taken when nobody is at this one to say yes. */
  acceptFrom?: string[];
  /** Ask even between the owner's own computers. */
  ask?: boolean;
  /** The largest file or folder sent through this core, 500 MiB by default. */
  maxBytes?: number;
};

export const FILES_KEYS = ["inbox", "acceptFrom", "ask", "maxBytes"];

export type RemoteConfig = {
  listen?: string;
  /** The relay's `wss://` address the core keeps a connection to. Undefined when it is off. */
  relay?: string;
  /** Lets remote devices see account emails. */
  showEmail?: boolean;
  /** The https address push services may contact, when there is no relay. Never an email. */
  pushContact?: string;
  /** Push service hosts to allow beyond the built-in list, as `push.example.org` or `.example.org`. */
  pushHosts?: string[];
  /** False sends "a session" in a push instead of the session's title. */
  pushTitles?: boolean;
  /** The modes a guest prompts a shared session in: `ask` (Ask and Plan) by default (kb/guest-modes.md). */
  guestModes?: GuestModes;
};

export type GuestModes = "ask" | "auto" | "any";
export const GUEST_MODES: GuestModes[] = ["ask", "auto", "any"];

export const REMOTE_KEYS = ["listen", "relay", "showEmail", "pushContact", "pushHosts", "pushTitles", "guestModes"];

/** Reads the config. One that does not parse, as one half written, is refused: the caller keeps what it had. */
export function readConfig(
  path: string,
  allowBypass: boolean,
): { ok: true; config: CoreConfig } | { ok: false; problem: string } {
  if (existsSync(path)) {
    try {
      Bun.TOML.parse(readFileSync(path, "utf8"));
    } catch (error) {
      return { ok: false, problem: `${path} does not parse (${(error as Error).message})` };
    }
  }
  const { defaults, problems } = agentDefaults(path, allowBypass);
  const { profiles, switchOnLimit, switchOrder, problems: more } = readProfiles(path);
  if (defaults.profile && !profiles.some((p) => p.id === defaults.profile)) {
    problems.push(`agent.profile ${defaults.profile} is not a profile`);
    delete defaults.profile;
  }
  const remote = readRemote(path, problems);
  const files = readFiles(path, problems);
  const idleCompact = readIdleCompact(path);
  return {
    ok: true,
    config: {
      defaults,
      profiles,
      switchOnLimit,
      limitsEvery: readLimitsEvery(path),
      messageCap: readMessageCap(path),
      ...(switchOrder ? { switchOrder } : {}),
      ...(idleCompact ? { idleCompact } : {}),
      remote,
      files,
      problems: [...problems, ...more],
    },
  };
}

export const LIMITS_EVERY = 10;

/** Why `[agent] limitsEvery` cannot be used: a whole number of minutes, 0 for off, else at least 1. */
export function limitsEveryProblem(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 24 * 60) return undefined;
  return "agent.limitsEvery should be a whole number of minutes, 0 to turn it off";
}

/** `[agent] limitsEvery`, or the default when it is missing or cannot be used (agentDefaults names why). */
function readLimitsEvery(path: string): number {
  if (!existsSync(path)) return LIMITS_EVERY;
  const config = Bun.TOML.parse(readFileSync(path, "utf8")) as { agent?: { limitsEvery?: unknown } };
  const value = config.agent?.limitsEvery;
  return limitsEveryProblem(value) ? LIMITS_EVERY : (value as number);
}

/** The context an `[agent] idleCompact = true` compacts at: half a 200k window (kb/idle-compact.md). */
export const IDLE_COMPACT_AT = 100_000;

/** Why `[agent] idleCompact` cannot be used: true, false, or a context size of at least 10k tokens. */
export function idleCompactProblem(value: unknown): string | undefined {
  if (typeof value === "boolean") return undefined;
  if (typeof value === "number" && Number.isInteger(value) && value >= 10_000) return undefined;
  return "agent.idleCompact should be true, false or a number of tokens of at least 10000";
}

/** `[agent] idleCompact` as tokens, or undefined when it is off or cannot be used. */
function readIdleCompact(path: string): number | undefined {
  if (!existsSync(path)) return undefined;
  const config = Bun.TOML.parse(readFileSync(path, "utf8")) as { agent?: { idleCompact?: unknown } };
  const value = config.agent?.idleCompact;
  if (idleCompactProblem(value) || value === false) return undefined;
  return value === true ? IDLE_COMPACT_AT : (value as number);
}

export const MESSAGE_CAP = 6;

/** Why `[agent] messageCap` cannot be used: a whole number of messages, 0 to hold every one. */
export function messageCapProblem(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 1000) return undefined;
  return "agent.messageCap should be a whole number of messages";
}

/** `[agent] messageCap`, or the default when it is missing or cannot be used (agentDefaults names why). */
function readMessageCap(path: string): number {
  if (!existsSync(path)) return MESSAGE_CAP;
  const config = Bun.TOML.parse(readFileSync(path, "utf8")) as { agent?: { messageCap?: unknown } };
  const value = config.agent?.messageCap;
  return messageCapProblem(value) ? MESSAGE_CAP : (value as number);
}

/** The relay of a config that names none. WISP_RELAY=off turns it off, as every test does. */
const unnamedRelay = (): RemoteConfig => (process.env.WISP_RELAY === RELAY_OFF ? {} : { relay: DEFAULT_RELAY });

function readRemote(path: string, problems: string[]): RemoteConfig {
  if (!existsSync(path)) return unnamedRelay();
  const table = (Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>).remote;
  if (table === undefined) return unnamedRelay();
  if (typeof table !== "object" || table === null || Array.isArray(table)) {
    problems.push("remote should be a table");
    return {};
  }
  // One named wrongly is not swapped for the default: the person meant another.
  const remote: RemoteConfig = "relay" in table ? {} : unnamedRelay();
  for (const [key, value] of Object.entries(table)) {
    const problem = remoteProblem(key, value);
    if (problem) {
      problems.push(problem);
    } else if (key === "listen") {
      remote.listen = value as string;
    } else if (key === "relay") {
      if (value !== RELAY_OFF) remote.relay = value as string;
    } else if (key === "pushContact") {
      remote.pushContact = value as string;
    } else if (key === "pushHosts") {
      remote.pushHosts = (value as string[]).map((h) => h.toLowerCase());
    } else if (key === "pushTitles") {
      remote.pushTitles = value as boolean;
    } else if (key === "guestModes") {
      remote.guestModes = value as GuestModes;
    } else {
      remote.showEmail = value as boolean;
    }
  }
  return remote;
}

function readFiles(path: string, problems: string[]): FilesConfig {
  if (!existsSync(path)) return {};
  const table = (Bun.TOML.parse(readFileSync(path, "utf8")) as Record<string, unknown>).files;
  if (table === undefined) return {};
  if (typeof table !== "object" || table === null || Array.isArray(table)) {
    problems.push("files should be a table");
    return {};
  }
  const files: FilesConfig = {};
  for (const [key, value] of Object.entries(table)) {
    const problem = filesProblem(key, value);
    if (problem) problems.push(problem);
    else if (key === "inbox") files.inbox = (value as string).replace(/^~(?=$|[\\/])/, homedir());
    else if (key === "acceptFrom") files.acceptFrom = value as string[];
    else if (key === "ask") files.ask = value as boolean;
    else files.maxBytes = value as number;
  }
  return files;
}

export function filesProblem(key: string, value: unknown): string | undefined {
  if (key === "inbox") return typeof value === "string" && value !== "" ? undefined : "files.inbox should be a folder";
  if (key === "acceptFrom") {
    const names = Array.isArray(value) && value.every((v) => typeof v === "string" && v !== "");
    return names ? undefined : "files.acceptFrom should list computer names";
  }
  if (key === "ask") return typeof value === "boolean" ? undefined : "files.ask should be true or false";
  if (key === "maxBytes") {
    return Number.isSafeInteger(value) && (value as number) > 0
      ? undefined
      : "files.maxBytes should be a number of bytes";
  }
  return `unknown key files.${key}`;
}

/** The token's `sub` goes to every push service, so it must be an https address, never an email. */
function pushContactProblem(value: unknown): string | undefined {
  const bad = "remote.pushContact should be an https:// address of yours, never an email";
  if (typeof value !== "string") return bad;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.username && !url.password && !value.includes("@")) return undefined;
    return bad;
  } catch {
    return bad;
  }
}

export function remoteProblem(key: string, value: unknown): string | undefined {
  if (key === "listen") {
    return typeof value === "string" && hostPort(value) ? undefined : "remote.listen should be host:port";
  }
  if (key === "relay") return value === RELAY_OFF ? undefined : relayUrlProblem(value);
  if (key === "showEmail") return typeof value === "boolean" ? undefined : "remote.showEmail should be true or false";
  if (key === "pushTitles") return typeof value === "boolean" ? undefined : "remote.pushTitles should be true or false";
  if (key === "guestModes") {
    return GUEST_MODES.includes(value as GuestModes) ? undefined : "remote.guestModes should be ask, auto or any";
  }
  if (key === "pushContact") return pushContactProblem(value);
  if (key === "pushHosts") {
    if (Array.isArray(value) && value.every(isHostName)) return undefined;
    return "remote.pushHosts should list host names, as push.example.org or .example.org";
  }
  return `unknown key remote.${key}`;
}

/** Names only: an address, or a name all of digits, could point the core at any machine. */
function isHostName(h: unknown): boolean {
  return typeof h === "string" && /^\.?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(h) && /[a-z]/i.test(h.split(".").at(-1)!);
}

/** `host:port` split, with `[::1]:port` for IPv6. Undefined when it is not one. */
export function hostPort(text: string): { host: string; port: number } | undefined {
  const m = /^(\[[0-9a-fA-F:.]+\]|[^:\s[\]]+):(\d{1,5})$/.exec(text);
  const port = m ? Number(m[2]) : NaN;
  if (!m || port > 65535) return undefined;
  return { host: m[1]!.replace(/^\[|\]$/g, ""), port };
}
