import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import type { Account, CoreInfo, CoreMessage, Profile } from "../protocol.ts";
import { type CoreConfig, LIMITS_EVERY, MESSAGE_CAP } from "./config.ts";
import type { AgentChoice, Baseline } from "./driver.ts";
import { gatewayModel, placeGateways } from "./gateway.ts";
import { backendOf, DEFAULT_PROFILE, type ProfileSpec, profileList } from "./profiles.ts";
import type { Session, SessionHooks } from "./session.ts";

/** How long one profile's account may take to answer before it is shown without one. */
const ACCOUNT_WAIT_MS = 10_000;

export type SettingsOptions = {
  defaults?: AgentChoice;
  profiles?: ProfileSpec[];
  switchOnLimit?: boolean;
  switchOrder?: string[];
  limitsEvery?: number;
  idleCompact?: number;
  messageCap?: number;
  remote?: CoreConfig["remote"];
  files?: CoreConfig["files"];
  account?(profile: ProfileSpec): Promise<Account | undefined>;
  baseline?(profile: ProfileSpec): Promise<Baseline | undefined>;
  forget?(profile: ProfileSpec): void;
  config?: string;
  flags?: { allowBypass: boolean; keepApiKey: boolean };
  reload?(): { ok: true; config: CoreConfig } | { ok: false; problem: string };
  watchMs?: number;
};

type Around = {
  build: string;
  data: string;
  socket: string;
  note(line: string): void;
  broadcast(message: CoreMessage): void;
  sessions(): Iterable<Session>;
  /** Called after a reload put a new `[remote]` table in force. */
  remoteChanged?(remote: CoreConfig["remote"]): void;
  remoteInfo?(): CoreInfo["remote"];
  limits?(): CoreInfo["limits"];
  workers?(): CoreInfo["workers"];
};

export type Settings = ReturnType<typeof coreSettings>;

/** `[agent]` and `[profiles]` in force, with what the backend said of each profile. */
export function coreSettings(options: SettingsOptions, around: Around) {
  const { note, broadcast } = around;
  const withDefault = (given: ProfileSpec[]) => {
    const all = given.some((p) => p.id === DEFAULT_PROFILE) ? given : [{ id: DEFAULT_PROFILE }, ...given];
    // wisp keeps a gateway profile's folder, written each time the config is put in force.
    const placed = placeGateways(all, around.data);
    for (const problem of placed.problems) note(problem);
    return placed.specs;
  };
  let settings: {
    defaults: AgentChoice;
    switchOnLimit: boolean;
    switchOrder?: string[];
    limitsEvery: number;
    idleCompact?: number;
    messageCap: number;
    remote: CoreConfig["remote"];
    files: CoreConfig["files"];
  } = {
    defaults: options.defaults ?? {},
    switchOnLimit: options.switchOnLimit ?? false,
    limitsEvery: options.limitsEvery ?? LIMITS_EVERY,
    messageCap: options.messageCap ?? MESSAGE_CAP,
    ...(options.switchOrder ? { switchOrder: options.switchOrder } : {}),
    ...(options.idleCompact ? { idleCompact: options.idleCompact } : {}),
    remote: options.remote ?? {},
    files: options.files ?? {},
  };
  let specs: ProfileSpec[] = withDefault(options.profiles ?? []);
  /** Every profile folder the config has named, so a session on a removed profile keeps running there. */
  const named = new Map(specs.map((s) => [s.id, s]));
  const baselines = new Map<string, Baseline>();
  const asking = new Map<string, Promise<Baseline | undefined>>();
  /** The last account each profile reported. Kept in memory only, never logged. */
  const accounts = new Map<string, Account>();
  const signedOut = new Set<string>();
  const defaultProfile = () => settings.defaults.profile ?? DEFAULT_PROFILE;

  const profilesHook: NonNullable<SessionHooks["profiles"]> = {
    list: () => profileList(specs),
    spec: (id) => named.get(id),
    order: settings.switchOrder ?? specs.map((p) => p.id),
    switchOnLimit: settings.switchOnLimit,
    limited: new Map(),
    defaultModel(id) {
      const known = baselines.get(id)?.model;
      if (known) return known;
      const spec = named.get(id);
      if (spec?.gateway) return gatewayModel(spec, []);
      return backendOf(spec) === "claude" ? "default" : undefined;
    },
  };

  function baselineOf(profile: string): Baseline | undefined {
    const known = baselines.get(profile);
    if (known) return known;
    const spec = specs.find((s) => s.id === profile);
    if (!options.baseline || !spec || asking.has(profile)) return undefined;
    const asked = options
      .baseline(spec)
      .then((b) => {
        if (!b) return undefined;
        baselines.set(profile, b);
        for (const session of around.sessions()) {
          if (session.profileOf() === profile) session.fill(b);
        }
        if (profile === defaultProfile()) broadcast(agentDefaults()!);
        return b;
      })
      .catch(() => {
        note(`the backend's models for ${profile} could not be read`);
        return undefined;
      })
      .finally(() => asking.delete(profile));
    asking.set(profile, asked);
    return undefined;
  }

  /** What a prompt in a new session would run with, once the backend answered for the default profile. */
  function agentDefaults(): CoreMessage | undefined {
    const b = baselines.get(defaultProfile());
    if (!b) return undefined;
    const d = settings.defaults;
    const model = d.model ?? b.model;
    const entry = b.models.find((m) => m.id === model);
    const mode = d.mode ?? b.mode;
    return {
      type: "agent_defaults",
      backend: backendOf(named.get(defaultProfile())),
      model,
      ...(entry?.resolved ? { resolved: entry.resolved } : {}),
      ...(entry?.name ? { modelName: entry.name } : {}),
      ...(d.effort ? { effort: d.effort } : {}),
      ...(mode ? { mode } : {}),
      profile: defaultProfile(),
    };
  }

  function coreInfo(profiles: Profile[]): { type: "core_info" } & CoreInfo {
    const { defaults, switchOnLimit, idleCompact, messageCap } = settings;
    const remote = around.remoteInfo?.();
    const limits = around.limits?.();
    const workers = around.workers?.();
    return {
      ...(limits?.length ? { limits } : {}),
      type: "core_info",
      core: around.build,
      data: around.data,
      socket: around.socket,
      ...(options.config ? { config: resolve(options.config), configExists: existsSync(options.config) } : {}),
      allowBypass: options.flags?.allowBypass ?? false,
      keepApiKey: options.flags?.keepApiKey ?? false,
      defaults: {
        ...defaults,
        switchOnLimit,
        switchOrder: profilesHook.order,
        messageCap,
        ...(idleCompact ? { idleCompact } : {}),
      },
      profiles,
      ...(remote ? { remote } : {}),
      ...(workers?.length ? { workers } : {}),
    };
  }

  const withKnown = (list: Profile[]): Profile[] =>
    list.map((p) => (p.available && accounts.has(p.id) ? { ...p, account: accounts.get(p.id)! } : p));

  async function profilesNow(): Promise<Profile[]> {
    const list = profileList(specs);
    const ask = options.account;
    if (!ask) return list;
    await Promise.all(
      list.map(async (p) => {
        const spec = specs.find((s) => s.id === p.id)!;
        // A gateway signed out is asked again: signing in makes it available.
        if (!p.available && !spec.gateway) {
          accounts.delete(p.id);
          return;
        }
        const timeout = new Promise<"late">((done) => {
          setTimeout(() => done("late"), ACCOUNT_WAIT_MS).unref?.();
        });
        try {
          const account = await Promise.race([ask(spec), timeout]);
          if (account === "late") {
            note(`account of ${p.id} did not answer in time`);
            return;
          }
          if (account) {
            accounts.set(p.id, account);
            signedOut.delete(p.id);
          } else {
            accounts.delete(p.id);
            signedOut.add(p.id);
          }
        } catch {
          // Without the error's text, which may name the account.
          note(`account of ${p.id} could not be read`);
        }
      }),
    );
    return withKnown(profileList(specs));
  }

  /** Pushes the profiles and `core_info` as they stand, then again once accounts answered. */
  function pushProfiles() {
    broadcast({ type: "profiles", profiles: withKnown(profileList(specs)) });
    broadcast(coreInfo(withKnown(profileList(specs))));
    void profilesNow().then((profiles) => {
      broadcast({ type: "profiles", profiles });
      broadcast(coreInfo(profiles));
    });
  }

  /** Pushes `core_info` alone, when something it reports changed outside the config, as the relay link. */
  function pushInfo() {
    broadcast(coreInfo(withKnown(profileList(specs))));
  }

  /** Puts a changed config in force: new sessions take it, running ones keep their choices. */
  function apply(config: CoreConfig) {
    const place = (s: ProfileSpec) => `${backendOf(s)} ${s.dir ?? ""} ${JSON.stringify(s.gateway ?? null)}`;
    const before = new Map(specs.map((s) => [s.id, place(s)]));
    const remoteBefore = JSON.stringify(settings.remote);
    settings = {
      defaults: config.defaults,
      switchOnLimit: config.switchOnLimit,
      ...(config.switchOrder ? { switchOrder: config.switchOrder } : {}),
      limitsEvery: config.limitsEvery,
      ...(config.idleCompact ? { idleCompact: config.idleCompact } : {}),
      messageCap: config.messageCap ?? MESSAGE_CAP,
      remote: config.remote,
      files: config.files,
    };
    specs = withDefault(config.profiles);
    for (const spec of specs) {
      if (before.get(spec.id) === place(spec)) continue;
      // A new folder, or one moved: what was known of the old one does not hold.
      baselines.delete(spec.id);
      accounts.delete(spec.id);
    }
    for (const spec of specs) named.set(spec.id, spec);
    hooks.defaults = settings.defaults;
    profilesHook.order = settings.switchOrder ?? specs.map((p) => p.id);
    profilesHook.switchOnLimit = settings.switchOnLimit;
    for (const problem of config.problems) note(`config: ${problem}`);
    note("config reloaded");
    if (JSON.stringify(settings.remote) !== remoteBefore) around.remoteChanged?.(settings.remote);
    pushProfiles();
    const known = agentDefaults();
    if (known) {
      broadcast(known);
    } else {
      baselineOf(defaultProfile());
    }
  }

  function refresh(spec: ProfileSpec) {
    options.forget?.(spec);
    baselines.delete(spec.id);
    accounts.delete(spec.id);
    baselineOf(spec.id);
    pushProfiles();
  }

  let seen = "none";
  const stamp = (file: string) => {
    try {
      const s = statSync(file);
      return `${s.mtimeMs} ${s.size} ${s.ino}`;
    } catch {
      return "none";
    }
  };

  /** Reads the config file now, as after a write the core made itself, so the watcher does not read it twice. */
  function reloadNow(): { ok: true } | { ok: false; problem: string } {
    if (!options.config || !options.reload) return { ok: false, problem: "the core has no config file to read" };
    seen = stamp(options.config);
    const read = options.reload();
    if (!read.ok) {
      note(`config: ${read.problem}. The core kept the settings in force`);
      return read;
    }
    apply(read.config);
    return { ok: true };
  }

  /** Polls the config file every `watchMs`, which sees a file written in place or replaced alike. */
  function watch(): () => void {
    const file = options.config;
    if (!file || !options.reload) return () => {};
    seen = stamp(file);
    const timer = setInterval(() => {
      if (stamp(file) !== seen) reloadNow();
    }, options.watchMs ?? 500);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  const hooks = { defaults: settings.defaults, profiles: profilesHook };

  return {
    hooks,
    get specs() {
      return specs;
    },
    get remote() {
      return settings.remote;
    },
    get files() {
      return settings.files;
    },
    limitsEvery: () => settings.limitsEvery,
    /** The context at which an idle session compacts, undefined when off (kb/idle-compact.md). */
    idleCompact: () => settings.idleCompact,
    messageCap: () => settings.messageCap,
    /** Known to need a sign-in: its folder is missing, or its account said it is not signed in. */
    needsLogin: (id: string) => !profileList(specs).find((p) => p.id === id)?.available || signedOut.has(id),
    defaultProfile,
    baselineOf,
    agentDefaults,
    coreInfo,
    pushInfo,
    withKnown,
    profilesNow,
    refresh,
    reloadNow,
    watch,
  };
}
