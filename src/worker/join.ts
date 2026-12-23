import { statSync } from "node:fs";
import { hostname } from "node:os";
import { channel, pair } from "../client/channel.ts";
import { type Connection, connectOver } from "../client/connection.ts";
import { coreName, type KnownCore, knownCores, rememberCore } from "../client/cores.ts";
import { clientFolder, deviceKey } from "../client/identity.ts";
import type { FileProgress } from "../protocol.ts";
import type { KeyPair } from "../wire/noise.ts";
import { cleanName, printable } from "../wire/text.ts";
import { Lent } from "./lent.ts";
import { hubHere, type McpHub } from "./mcp.ts";
import { realRoot } from "./paths.ts";
import { keepServing } from "./serve.ts";
import type { FileHandlers } from "./transfer.ts";

export const JOIN_USAGE =
  "usage: wisp join [INVITE | LINK] [--dir PATH] [--add-dir PATH]... [--name NAME] [--core CORE] [--headless] [--accept-files COMPUTER]...";

export type JoinIO = {
  out(line: string): void;
  err(line: string): void;
  /** Where this device keeps its key and cores, `clientFolder()` by default. */
  folder?: string;
  /** The folder offered without --dir. */
  cwd?: string;
  /** Stops the worker, as ctrl+c does. */
  signal?: AbortSignal;
};

/** Runs a worker inside this process and resolves with why it stopped. `first` is used before dialling. */
export function startWorker(opts: {
  core: KnownCore;
  keyPair: KeyPair;
  root: string;
  name?: string;
  note(line: string): void;
  signal?: AbortSignal;
  client?: string;
  first?: Connection;
  files?: FileHandlers;
  /** The folders lent, `root` first: whoever holds it can lend more while this runs. */
  lent?: Lent;
  /** This computer's MCP servers: made here and stopped with the worker when not given. */
  mcp?: McpHub;
}): Promise<string> {
  const client = opts.client ?? "wisp join";
  const lent = opts.lent ?? new Lent(opts.root);
  const mcp = opts.mcp ?? hubHere(lent, opts.note);
  let first = opts.first;
  const dial = () => {
    const ready = first;
    first = undefined;
    return ready ? Promise.resolve(ready) : connectOver(channel(opts.core, opts.keyPair, client), client);
  };
  return withMcp(mcp, !opts.mcp, () =>
    keepServing(dial, {
      core: opts.core.name,
      root: opts.root,
      note: opts.note,
      lent,
      mcp,
      ...(opts.name ? { name: opts.name } : {}),
      ...(opts.signal ? { stop: opts.signal } : {}),
      ...(opts.files ? { files: opts.files } : {}),
    }),
  );
}

/** Starts the servers that are on before the first offer, and stops them after when `own`. */
export async function withMcp(mcp: McpHub, own: boolean, serve: () => Promise<string>): Promise<string> {
  await mcp.refresh();
  try {
    return await serve();
  } finally {
    if (own) await mcp.stop();
  }
}

export function uniqueName(wanted: string, taken: string[]): string {
  let name = wanted;
  for (let n = 2; taken.includes(name); n++) name = `${wanted}-${n}`;
  return name;
}

function parse(
  argv: string[],
):
  | { ticket?: string; dir?: string; name?: string; core?: string; acceptFrom?: string[]; addDirs?: string[] }
  | undefined {
  const found: Record<string, string> = {};
  const acceptFrom: string[] = [];
  const addDirs: string[] = [];
  let ticket: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--headless") continue;
    if (arg === "--add-dir" && i + 1 < argv.length) {
      addDirs.push(argv[++i]!);
      continue;
    }
    if (arg === "--accept-files" && i + 1 < argv.length) {
      i++;
      acceptFrom.push(
        ...argv[i]!.split(",")
          .map((n) => n.trim())
          .filter(Boolean),
      );
      continue;
    }
    if (["--dir", "--name", "--core"].includes(arg) && i + 1 < argv.length) {
      i++;
      found[arg.slice(2)] = argv[i]!;
    } else if (!arg.startsWith("--") && ticket === undefined) {
      ticket = arg;
    } else {
      return undefined;
    }
  }
  return {
    ...found,
    ...(ticket ? { ticket } : {}),
    ...(acceptFrom.length ? { acceptFrom } : {}),
    ...(addDirs.length ? { addDirs } : {}),
  };
}

/** `acceptFrom`: computers whose files this one takes without asking (`--accept-files`). */
export type JoinTarget = {
  core: KnownCore;
  keyPair: KeyPair;
  root: string;
  name?: string;
  first?: Connection;
  acceptFrom?: string[];
  /** Folders lent beside `root` from the start (`--add-dir`). */
  lent?: Lent;
};

/** A number is the exit code when it cannot, the reason already said on `io.err`. */
export async function joinTarget(argv: string[], io: JoinIO): Promise<JoinTarget | number> {
  const args = parse(argv);
  if (!args) {
    io.err(JOIN_USAGE);
    return 2;
  }
  let root: string;
  try {
    root = realRoot(args.dir ?? io.cwd ?? process.cwd());
    if (!statSync(root).isDirectory()) throw new Error();
  } catch {
    io.err(`wisp join: ${args.dir ?? "this folder"} is not a folder`);
    return 2;
  }
  let lent: Lent | undefined;
  try {
    lent = lentWith(root, args.addDirs, io.cwd ?? process.cwd());
  } catch (error) {
    io.err(`wisp join: ${(error as Error).message}`);
    return 2;
  }
  const folder = io.folder ?? clientFolder();
  try {
    const keyPair = deviceKey(folder);
    const found = args.ticket
      ? await paired(args.ticket, args.name ?? hostname(), keyPair, folder, io)
      : stored(folder, args.core, io);
    if (!found) return 1;
    return {
      core: found.core,
      keyPair,
      root,
      ...(args.name ? { name: args.name } : {}),
      ...(found.first ? { first: found.first } : {}),
      ...(args.acceptFrom ? { acceptFrom: args.acceptFrom } : {}),
      ...(lent ? { lent } : {}),
    };
  } catch (error) {
    io.err(`wisp join: ${error instanceof Error ? error.message : String(error)}`);
    return 1;
  }
}

/** `wisp join --headless`. Without `--headless` on a terminal, src/tui/join.ts runs a UI beside the worker. */
export async function joinCommand(argv: string[], io: JoinIO): Promise<number> {
  const target = await joinTarget(argv, io);
  if (typeof target === "number") return target;
  io.out(`sharing ${target.root} with ${printable(target.core.name)} while this runs. ctrl+c - stop`);
  const note = (line: string) => io.out(`${new Date().toISOString().slice(11, 19)} ${line}`);
  // Nobody is here to ask: a file is taken only from a computer named with --accept-files.
  const files: FileHandlers = { acceptFrom: target.acceptFrom ?? [], progress: (p) => fileNote(note, p) };
  const why = await startWorker({ ...target, note, files, ...(io.signal ? { signal: io.signal } : {}) });
  if (io.signal?.aborted) return 0;
  io.err(`wisp join stops: ${why}`);
  return 1;
}

/** The folders of `--add-dir`, each checked as /add-dir checks one. Undefined for none. */
export function lentWith(root: string, dirs: string[] | undefined, cwd: string): Lent | undefined {
  if (!dirs?.length) return undefined;
  const lent = new Lent(root);
  for (const dir of dirs) lent.add(dir, cwd);
  return lent;
}

function fileNote(note: (line: string) => void, p: FileProgress) {
  if (p.state === "done") note(`${printable(p.from)} sent ${printable(p.name)}: ${printable(p.text ?? "")}`);
  if (p.state === "failed")
    note(`${printable(p.name)} from ${printable(p.from)} did not arrive: ${printable(p.text ?? "")}`);
}

async function paired(
  ticket: string,
  name: string,
  keyPair: KeyPair,
  folder: string,
  io: JoinIO,
): Promise<{ core: KnownCore; first: Connection } | undefined> {
  const done = await pair({ keyPair, name, client: "wisp join", ticket });
  if (!done.ok) {
    io.err(`wisp join: could not pair: ${done.reason}`);
    return undefined;
  }
  const known = knownCores(folder);
  const draft: KnownCore = { name: "core", key: done.coreKey, addresses: done.addresses, added: Date.now() };
  const first = await connectOver(channel(draft, keyPair, "wisp join"), "wisp join");
  const same = known.find((c) => c.key === done.coreKey);
  const taken = known.filter((c) => c.key !== done.coreKey).map((c) => c.name);
  const own = cleanName(first.welcome.name);
  let named = same?.name;
  if (named === undefined) named = own ? uniqueName(own, taken) : coreName(done.addresses, taken);
  const core = { ...draft, name: named };
  rememberCore(folder, core, true);
  io.out(`paired as "${printable(done.device.name)}" with ${printable(core.name)}`);
  return { core, first };
}

function stored(
  folder: string,
  wanted: string | undefined,
  io: JoinIO,
): { core: KnownCore; first?: undefined } | undefined {
  const cores = knownCores(folder);
  const only = cores.length === 1 ? cores[0] : undefined;
  const core = wanted ? cores.find((c) => c.name === wanted) : only;
  if (core) return { core };
  if (!cores.length) {
    io.err("wisp join shares a folder of this computer with someone's wisp, for Claude to work in.");
    io.err("Ask the person who runs it for an invite: they type /invite in wisp and send it to you.");
    io.err("Then run, in your project folder: wisp join <invite>");
    return undefined;
  }
  const names = cores.map((c) => printable(c.name)).join(", ");
  if (wanted) {
    io.err(`wisp join: no computer named ${printable(wanted)}. Paired with: ${names}`);
  } else {
    io.err(`wisp join: paired with more than one computer: give one with --core NAME (${names})`);
  }
  return undefined;
}
