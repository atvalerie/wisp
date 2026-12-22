import { homedir } from "node:os";
import { dirname } from "node:path";
import { channel } from "../client/channel.ts";
import { type Connection, connect, connectOrStart } from "../client/connection.ts";
import { type KnownCore, knownCores, rememberCore, storedCores } from "../client/cores.ts";
import { clientFolder, deviceKey } from "../client/identity.ts";
import { cardOf, keptFrom } from "../client/kept.ts";
import type { IntroducedCore, Profile } from "../protocol.ts";
import { type AppOptions, runApp } from "./app.ts";
import type { Grid } from "./grid.ts";
import type { OtherCore } from "./links.ts";
import { ansiLines } from "./paint.ts";
import { uiTarget } from "./platform.ts";
import { refusal } from "./refusal.ts";
import { configPath, defaultsToml, load } from "./settings.ts";
import { infoArrived } from "./settings-screen.ts";
import { applyUpdate, initialState } from "./state.ts";
import { startLaunch } from "./update.ts";
import { frame } from "./views/frame.ts";

/** Takes the UI's own flags out of argv. The rest are the shared ones `main.ts` parses. */
export function uiFlags(argv: string[]): {
  frame?: { width: number; height: number };
  ansi: boolean;
  printDefaults: boolean;
  settings: boolean;
  core?: string;
  local: boolean;
  rest: string[];
} {
  const rest: string[] = [];
  let core: string | undefined;
  let size: { width: number; height: number } | undefined;
  let ansi = false;
  let printDefaults = false;
  let settings = false;
  let local = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--frame") {
      const m = /^(\d+)x(\d+)$/.exec(argv[++i] ?? "");
      if (!m) throw new Error("--frame takes WIDTHxHEIGHT, as in 110x32");
      size = { width: Number(m[1]), height: Number(m[2]) };
    } else if (arg === "--core") {
      core = argv[++i];
      if (!core) throw new Error("--core takes the name of a paired computer: wisp cores lists them");
    } else if (arg === "--ansi") {
      ansi = true;
    } else if (arg === "--print-defaults") {
      printDefaults = true;
    } else if (arg === "--settings") {
      settings = true;
    } else if (arg === "--local") {
      local = true;
    } else {
      rest.push(arg);
    }
  }
  if (core && local) throw new Error("--core and --local each pick the computers: give one of them");
  return { frame: size, ansi, printDefaults, settings, ...(core ? { core } : {}), local, rest };
}

/** `bare`: `wisp` alone. `ran`: this machine has core data, or a core on the socket. */
export type UiArgs = ReturnType<typeof uiFlags> & {
  socket: string;
  data: string;
  session?: string;
  coreCommand: string[];
  bare: boolean;
  ran: boolean;
};

export async function ui(args: UiArgs): Promise<void> {
  if (args.printDefaults) {
    process.stdout.write(defaultsToml());
    return;
  }
  if (args.frame) return printFrame(args, args.frame);
  if (args.core && args.frame) throw new Error("--frame prints this computer only");
  if (!process.stdin.isTTY || !process.stdout.isTTY)
    throw new Error("wisp ui needs a terminal. Use --frame WxH to print one frame.");
  // Each way in ends, or answers "local": Claude on this machine, chosen on a first-run screen.
  const target = wayIn(args);
  if ("core" in target && (await remoteUi(target.core, args.session, undefined, target.others)) !== "local") return;
  if ("firstRun" in target && (await (await import("./join.ts")).firstRun()) !== "local") return;
  let first = true;
  await runApp({
    session: args.session,
    configPath: configPath(),
    others: args.local || !load(configPath()).settings.layout.allCores ? [] : otherCores(),
    extra: { remember: remember(clientFolder()), stored: () => knownCores(clientFolder()), dial: dialStored },
    notices: storedCores(clientFolder()).skipped,
    socket: args.socket,
    connect: () => {
      if (!first) return connect(args.socket, "wisp ui");
      first = false;
      return connectOrStart(args.socket, args.data, args.coreCommand, "wisp ui");
    },
  });
}

function wayIn(args: UiArgs): ReturnType<typeof uiTarget> {
  if (args.core) return { core: args.core, others: [] };
  if (args.local) return { local: true };
  return uiTarget(
    knownCores(clientFolder()).map((c) => c.name),
    args,
  );
}

/** A stored core by name, dialled, for one paired from inside the client. */
function dialStored(name: string): OtherCore | undefined {
  const folder = clientFolder();
  const core = knownCores(folder).find((c) => c.name === name);
  return core && dialled(core, deviceKey(folder));
}

/** Every paired core, each dialled on its own when its link starts. */
function otherCores(): OtherCore[] {
  const folder = clientFolder();
  const cores = knownCores(folder);
  if (!cores.length) return [];
  const keys = deviceKey(folder);
  return cores.map((core) => dialled(core, keys));
}

function dialled(core: KnownCore, keys: ReturnType<typeof deviceKey>): OtherCore {
  const dial = channel(core, keys, "wisp ui");
  return { name: core.name, connect: () => connect(dial, "wisp ui"), card: cardOf(core) };
}

export { cardOf };

/** Keeps an introduced core as a ticket would, its key pinned, and dials it. */
export function remember(folder: string): (core: IntroducedCore) => OtherCore {
  return (core) => {
    const known = keptFrom(core);
    rememberCore(folder, known);
    return dialled(known, deviceKey(folder));
  };
}

/** The first dial happens before the screen is taken, so a changed key is said plainly in the terminal. */
export async function remoteUi(
  name: string,
  session?: string,
  started?: AppOptions["started"],
  others: string[] = [],
): Promise<"local" | undefined> {
  const folder = clientFolder();
  const core = knownCores(folder).find((c) => c.name === name);
  if (!core)
    throw new Error(`no computer named ${name}: wisp cores lists them, and an invite pasted into wisp adds one`);
  const dial = channel(core, deviceKey(folder), "wisp ui");
  let first: Promise<Connection> | undefined = connect(dial, "wisp ui");
  // A computer that removed this device is shown inside the client, where it can be forgotten.
  await first.catch((error: Error) => {
    if (!refusal(error)) throw error;
  });
  const how = await runApp({
    session,
    configPath: configPath(),
    core: name,
    others: otherCores().filter((o) => others.includes(o.name)),
    extra: { card: cardOf(core), remember: remember(folder), stored: () => knownCores(folder), dial: dialStored },
    ...(started ? { started } : {}),
    connect: () => {
      const c = first ?? connect(dial, "wisp ui");
      first = undefined;
      return c;
    },
  });
  // Forgetting the last computer starts over, as a fresh start does: "local" asks the caller for Claude here.
  if (how === "firstRun" && (await (await import("./join.ts")).firstRun()) === "local") return "local";
  return undefined;
}

/** One frame of the current state as text: how scripts and tests look at the real thing. */
async function printFrame(args: UiArgs, size: { width: number; height: number }) {
  const { settings } = load(configPath());
  const state = initialState(settings, size, process.cwd(), homedir());
  startLaunch(state, () => {}, dirname(configPath()), configPath(), false);
  const conn = await connect(args.socket, "wisp ui --frame");
  state.me = conn.welcome.user;
  state.modes = conn.welcome.modes ?? {};
  state.connection = { state: "connected" };
  state.sessions = (await conn.request({ type: "list_sessions" })).sessions;
  state.limits = { ...conn.limits };
  state.profileLimits = { ...conn.profileLimits };
  for (let waited = 0; !Object.keys(conn.agentDefaults).length && waited < 500; waited += 20) await Bun.sleep(20);
  state.agentDefaults = { ...conn.agentDefaults };
  state.profiles = (conn.welcome.profiles ?? []).map(withoutEmail);
  const here = state.sessions.filter((s) => s.cwd === state.cwd).sort((a, b) => b.updatedAt - a.updatedAt);
  state.open = args.session ?? here[0]?.id;
  if (args.settings) {
    state.settingsView = { top: 0 };
    infoArrived(state, await conn.request({ type: "core_info" }));
  }
  if (state.open) {
    const reading = (async () => {
      for await (const u of conn.updates) applyUpdate(state, u.session, u);
    })();
    await conn.request({ type: "attach", session: state.open, from: 0 });
    await Bun.sleep(0);
    conn.close();
    await reading;
  } else {
    conn.close();
  }
  const { grid } = frame(state);
  process.stdout.write(`${args.ansi ? ansiLines(grid, settings.colors) : plainLines(grid)}\n`);
}

/** A printed frame shows an email only when it is the settings screen. */
export function withoutEmail(profile: Profile): Profile {
  if (!profile.account?.email) return profile;
  const { email: _, ...account } = profile.account;
  return { ...profile, account };
}

function plainLines(grid: Grid): string {
  return grid
    .rows()
    .map((r) => r.replace(/\u{10eeee}[̀-\u{1d244}]*/gu, " ").trimEnd())
    .join("\n");
}
