import { hostname } from "node:os";
import { printable } from "../wire/text.ts";
import { groupCode, pair, unpairFrom, wsUrl } from "./channel.ts";
import { coreName, forgetCore, knownCores, rememberCore, storedCores } from "./cores.ts";
import { clientFolder, deviceKey } from "./identity.ts";

export const PAIR_USAGE = `usage:
  wisp pair <ticket> [--name NAME] [--as NAME]      pair this device with a ticket from a computer's devices screen
  wisp pair <host:port> [--name NAME] [--as NAME]   pair by comparing a code with the computer's owner
  wisp cores                                        list the computers this device is connected to
  wisp cores forget <NAME>                          forget one, as f does on /devices: an invite is the way back`;

type Out = {
  out(line: string): void;
  err(line: string): void;
  folder?: string;
  ask?(question: string): Promise<string>;
};

const io = (o: Partial<Out> = {}): Required<Out> => ({
  out: o.out ?? ((l) => process.stdout.write(`${l}\n`)),
  err: o.err ?? ((l) => process.stderr.write(`${l}\n`)),
  folder: o.folder ?? clientFolder(),
  ask: o.ask ?? askLine,
});

async function askLine(question: string): Promise<string> {
  process.stdout.write(`${question} `);
  for await (const line of console) return line;
  return "";
}

function flags(argv: string[]): { rest: string[]; name?: string; as?: string } | undefined {
  const rest: string[] = [];
  const found: { name?: string; as?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if ((arg === "--name" || arg === "--as") && i + 1 < argv.length) found[arg.slice(2) as "name" | "as"] = argv[++i]!;
    else if (arg.startsWith("--")) return undefined;
    else rest.push(arg);
  }
  return { rest, ...found };
}

export async function pairCommand(argv: string[], opts: Partial<Out> = {}): Promise<number> {
  const { err } = io(opts);
  try {
    return await pairing(argv, opts);
  } catch (error) {
    err(`wisp: could not pair: ${(error as Error)?.message ?? String(error)}`);
    return 1;
  }
}

async function pairing(argv: string[], opts: Partial<Out>): Promise<number> {
  const { out, err, folder, ask } = io(opts);
  const parsed = flags(argv);
  const target = parsed?.rest[0];
  if (!parsed || !target || parsed.rest.length > 1) {
    err(PAIR_USAGE);
    return 2;
  }
  const name = parsed.name ?? hostname();
  const keyPair = deviceKey(folder);
  const ticket = target.startsWith("wisp1:") ? target : undefined;
  if (!ticket) out(`asking ${wsUrl(target)} to pair this device as "${name}"`);
  const paired = await pair({
    keyPair,
    name,
    client: "wisp pair",
    ...(ticket ? { ticket } : { address: target }),
    waiting(code, expiresAt) {
      const minutes = Math.max(1, Math.round((expiresAt - Date.now()) / 60_000));
      out(`code ${groupCode(code)}`);
      out(
        `approve it on the devices screen of the computer that runs the agents if it shows the same code. Waiting up to ${minutes} min.`,
      );
    },
    async confirm(code) {
      const answer = await ask(
        `Did ${parsed.as ?? target} show ${groupCode(code)}, and did you approve it there? [y/n]`,
      );
      return /^\s*y(es)?\s*$/i.test(answer);
    },
  });
  if (!paired.ok) {
    err(`wisp: could not pair: ${paired.reason}`);
    return 1;
  }
  const taken = knownCores(folder)
    .filter((c) => c.key !== paired.coreKey)
    .map((c) => c.name);
  const core = parsed.as ?? coreName(paired.addresses, taken);
  rememberCore(folder, { name: core, key: paired.coreKey, addresses: paired.addresses, added: Date.now() }, true);
  out(
    `paired as "${printable(paired.device.name)}" with ${printable(core)}. Open it with wisp ui --core ${printable(core)}`,
  );
  return 0;
}

export async function coresCommand(argv: string[], opts: Partial<Out> = {}): Promise<number> {
  try {
    return await cores(argv, opts);
  } catch (error) {
    io(opts).err(`wisp: ${(error as Error)?.message ?? String(error)}`);
    return 1;
  }
}

async function cores(argv: string[], opts: Partial<Out>): Promise<number> {
  const { out, err, folder } = io(opts);
  if (argv[0] === "forget" && argv[1] && argv.length === 2) {
    const core = knownCores(folder).find((c) => c.name === argv[1]);
    if (!core) {
      err(`wisp: no computer named ${printable(argv[1])}`);
      return 1;
    }
    const told = await unpairFrom(core, deviceKey(folder), "wisp cores");
    forgetCore(folder, core.name);
    const name = printable(core.name);
    out(
      told
        ? `forgot ${name}, and it forgot this device.`
        : `forgot ${name}. It could not be reached, so it may still list this device.`,
    );
    return 0;
  }
  if (argv.length) {
    err(PAIR_USAGE);
    return 2;
  }
  const { cores, skipped } = storedCores(folder);
  for (const line of skipped) err(`wisp: ${printable(line, 200)}`);
  if (!cores.length) out("no computers yet: an invite pasted into wisp adds one");
  for (const c of cores) {
    const addresses = c.addresses.map((a) => printable(a, 300)).join(" ");
    const paired = new Date(c.added).toISOString().slice(0, 10);
    out(`${printable(c.name)}   ${addresses}   key ${c.key.slice(0, 16)}   paired ${paired}`);
  }
  return 0;
}
