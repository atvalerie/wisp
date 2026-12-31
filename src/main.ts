#!/usr/bin/env bun
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { profileLabel } from "./client/accounts.ts";
import { connect, connectOrStart, type Update } from "./client/connection.ts";
import { clientFolder } from "./client/identity.ts";
import { limitsCommand } from "./client/limits-cli.ts";
import { sniffMime } from "./client/picture.ts";
import { statsText } from "./client/stats.ts";
import { backends } from "./core/backends.ts";
import { type CoreConfig, configPath, LIMITS_EVERY, readConfig } from "./core/config.ts";
import { promptAppend } from "./core/prompt-append.ts";
import { remoteLayer } from "./core/remote.ts";
import { AlreadyRunning, startCore } from "./core/server.ts";
import { answers } from "./core/socket.ts";
import { isPipe, userPipe } from "./local-socket.ts";
import type { AgentId, Event } from "./protocol.ts";
import { readTrayConfig } from "./tray/config.ts";
import { selfCommand } from "./tray/terminal.ts";
import { hideEmails } from "./wire/text.ts";

const USAGE = `usage:
  wisp [ui] [--socket PATH] [--data DIR] [--session ID] [--frame WxH [--ansi] [--settings]] [--print-defaults]   the terminal UI
  wisp ui --core NAME [--session ID]                          the terminal UI on one paired computer only
  wisp ui --local                                            the terminal UI on this computer only, without the paired ones
  wisp pair <ticket | host:port> [--name NAME] [--as NAME]   pair this device with a computer that runs the agents
  wisp cores [forget NAME]                                  the computers this device paired with
  wisp web [--port N]                                       serve the web client on 127.0.0.1, for a browser here
  wisp core [--data DIR] [--socket PATH] [--keep-api-key] [--allow-bypass]   run the agents' side in the foreground
  wisp say [--socket PATH] [--data DIR] [--cwd DIR] [--session ID] [--image PATH]... <text>
  wisp sessions [--socket PATH]                             list sessions
  wisp import FILE [--cwd DIR] [--profile ID]               make a session from a Claude Code transcript or a .wisp export
  wisp export SESSION [FILE.wisp] | --claude                write a session to a file for another wisp, or hand it to claude
  wisp limits [--socket PATH] [--json] [--refresh]          each account's usage limits
  wisp stats [--socket PATH] [--json]                       who used how much of the accounts
  wisp mcp list | add NAME -- COMMAND ARGS... | add NAME URL | remove NAME   this computer's MCP servers for wisp
  wisp send PATH [--to COMPUTER] [--core NAME] [--socket PATH]   send a file or folder from here to another computer
  wisp ticket [--socket PATH] [--worker] [--approver]       a one-use pairing ticket from this computer
  wisp join [INVITE] [--dir PATH] [--add-dir PATH] [--name NAME] [--core NAME] [--headless] [--accept-files COMPUTER]   paste an invite, then share this folder while wisp is open
  wisp worker --core NAME --dir PATH [--add-dir PATH] [--name LABEL] [--accept-files COMPUTER]   share PATH with a paired computer, with no one at this one
  wisp tray --socket PATH --config FILE                     the tray icon (started by wisp itself, [core] tray)
  wisp stop [--socket PATH]                                 stop wisp on this computer
  wisp restart [--socket PATH] [--data DIR] [--force]       stop wisp on this computer and start it again
  wisp update [--socket PATH]                               pull the newest wisp, or download the newest release
  wisp changelog                                            what changed in wisp
  wisp version                                              this wisp's version and commit
  wisp keys                                                 what each key press sends, and what wisp reads it as
  wisp relay [--listen HOST:PORT] [--files DIR] ...         run a relay (wisp relay --help)
  wisp install [--to DIR]                                   copy this built wisp into ~/.local/bin or DIR`;

const VALUED = new Set(["--data", "--socket", "--cwd", "--session", "--profile"]);
const SWITCHES = [
  "--claude",
  "--keep-api-key",
  "--allow-bypass",
  "--force",
  "--json",
  "--refresh",
  "--worker",
  "--approver",
];

function parse(argv: string[]) {
  const flags: Record<string, string | true> = {};
  const rest: string[] = [];
  const images: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--image" && i + 1 < argv.length) {
      images.push(resolve(argv[++i]!));
    } else if (VALUED.has(arg) && i + 1 < argv.length) {
      flags[arg] = argv[++i]!;
    } else if (SWITCHES.includes(arg)) {
      flags[arg] = true;
    } else if (arg.startsWith("--")) {
      fail(`unknown option ${arg}\n${USAGE}`);
    } else {
      rest.push(arg);
    }
  }
  const socket = (flags["--socket"] as string | undefined) ?? defaultSocket();
  if (!isAbsolute(socket)) fail("--socket must be an absolute path");
  const data = resolve((flags["--data"] as string | undefined) ?? defaultData());
  return { flags, rest, socket, data, images };
}

/** On Windows the folder for what stays on this machine, private to the user by its place. */
function defaultData(): string {
  const { XDG_DATA_HOME, LOCALAPPDATA } = process.env;
  const local = process.platform === "win32" ? LOCALAPPDATA || join(homedir(), "AppData", "Local") : undefined;
  return join(XDG_DATA_HOME || local || join(homedir(), ".local/share"), "wisp");
}

function defaultSocket(): string {
  const runtime = process.env.XDG_RUNTIME_DIR;
  if (process.platform === "win32") return userPipe(clientFolder());
  return join(runtime ? join(runtime, "wisp") : `/tmp/wisp-${process.getuid!()}`, "core.sock");
}

function fail(message: string, code = 2): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

async function core(args: ReturnType<typeof parse>) {
  const keepApiKey = args.flags["--keep-api-key"] === true;
  const note = (line: string) => process.stderr.write(`${new Date().toISOString()} ${line}\n`);
  const path = configPath();
  // Read once: a core turned to yolo or back takes effect when it starts again (kb/yolo.md).
  const allowBypass = args.flags["--allow-bypass"] === true || readTrayConfig(path).yolo;
  const read = readConfig(path, allowBypass);
  if (!read.ok) note(`config: ${read.problem}, so none of it applies until it does`);
  const config: CoreConfig = read.ok
    ? read.config
    : {
        defaults: {},
        profiles: [],
        switchOnLimit: false,
        limitsEvery: LIMITS_EVERY,
        remote: {},
        files: {},
        problems: [],
      };
  for (const problem of config.problems) note(`config: ${problem}`);
  try {
    const running = await startCore({
      data: args.data,
      socket: args.socket,
      note,
      defaults: config.defaults,
      ...backends({ keepApiKey, allowBypass, append: () => promptAppend(path) }),
      profiles: config.profiles,
      switchOnLimit: config.switchOnLimit,
      switchOrder: config.switchOrder,
      limitsEvery: config.limitsEvery,
      ...(config.idleCompact ? { idleCompact: config.idleCompact } : {}),
      messageCap: config.messageCap,
      remote: config.remote,
      files: config.files,
      reload: () => readConfig(path, allowBypass),
      config: path,
      flags: { allowBypass, keepApiKey },
      remoteLayer: remoteLayer(),
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void running.stop());
    const tray = (await import("./tray/start.ts")).startTray({ config: path, socket: args.socket, note });
    await running.stopped;
    tray.stop();
    process.exit(0);
  } catch (error) {
    if (error instanceof AlreadyRunning) fail(error.message, 3);
    throw error;
  }
}

async function say(args: ReturnType<typeof parse>) {
  const text = args.rest.join(" ");
  if (!text && !args.images.length) fail(USAGE);
  for (const path of args.images) {
    const head = await Bun.file(path)
      .slice(0, 16)
      .arrayBuffer()
      .catch(() => new ArrayBuffer(0));
    if (!sniffMime(new Uint8Array(head))) fail(`wisp: ${path} is not a PNG, JPEG, GIF or WebP picture`, 1);
  }
  const conn = await connectOrStart(args.socket, args.data, coreCommand(args), "wisp say");
  let session = args.flags["--session"] as string | undefined;
  if (session === undefined) {
    const cwd = resolve((args.flags["--cwd"] as string | undefined) ?? ".");
    session = (await conn.request({ type: "create_session", cwd })).session.id;
  }
  await conn.request({ type: "attach", session, from: 0 });
  const images = args.images.map((path) => ({ path }));
  const promptSeq = conn
    .request({ type: "prompt", session, text, ...(images.length ? { images } : {}) })
    .then((r) => r.seq);
  process.on("SIGINT", () => conn.request({ type: "cancel", session }).catch(() => process.exit(130)));

  let mine: number | undefined;
  let agent: AgentId | undefined;
  const streamed = new Set<string>();
  const backlog: Update[] = [];
  let questions = Promise.resolve();
  promptSeq.then(
    (seq) => {
      mine = seq;
      for (const update of backlog.splice(0)) show(update);
    },
    (error) => fail(`wisp: ${error.message}`, 1),
  );

  function show(update: Update) {
    // Its subagent's spend is a client's row, not a line to print.
    if (update.type === "subagent_progress" || update.type === "subagent_context" || update.type === "outline") return;
    if (update.type === "delta") {
      if (update.agent !== agent || update.kind !== "message" || update.parent) return;
      streamed.add(update.id);
      process.stdout.write(update.text);
      return;
    }
    const e = update.event;
    if (e.seq < mine!) return;
    if (e.type === "prompt") agent = e.agent;
    if (agent && "agent" in e && e.agent === agent) print(e);
  }

  function print(e: Event) {
    switch (e.type) {
      case "message":
        if (e.parent) return;
        process.stdout.write(streamed.has(e.id) ? "\n" : `${e.text}\n`);
        return;
      case "tool_call":
        process.stdout.write(`- ${e.title}\n`);
        return;
      case "tool_result": {
        const first = e.text ? `: ${e.text.split("\n")[0]!.slice(0, 100)}` : "";
        process.stdout.write(`  ${e.ok ? "ok" : "failed"}${first}\n`);
        return;
      }
      case "asked":
        questions = questions.then(async () => {
          const kinds: Record<string, string> = { y: "allow", a: "allow_always", n: "reject" };
          let kind: string | undefined;
          while (!kind) {
            process.stdout.write(`? ${e.title} [y]es / [a]lways / [n]o: `);
            const line = await readLine();
            if (line === null) {
              process.stdout.write("\n");
              return void conn.request({ type: "cancel", session: session!, agent: e.agent }).catch(() => {});
            }
            kind = kinds[line.trim().charAt(0).toLowerCase()];
          }
          const choice = e.choices.find((c) => c.kind === kind) ?? e.choices.find((c) => c.kind === "reject")!;
          await conn.request({ type: "answer", session: session!, ask: e.ask, choice: choice.id }).catch(() => {});
        });
        return;
      case "agent_state":
        if (e.message) process.stderr.write(`${e.state}: ${e.message}\n`);
        return;
      case "turn_ended": {
        const u = e.usage;
        const cost = u?.costUsd === undefined ? "" : `   $${u.costUsd.toFixed(4)}`;
        let usage = "";
        if (u) {
          const tokens = `in ${u.input} out ${u.output} cache read ${u.cacheRead} write ${u.cacheWrite}`;
          usage = ` in ${(u.durationMs / 1000).toFixed(1)}s   ${tokens}${cost}`;
        }
        const message = e.message ? `: ${e.message}` : "";
        process.stdout.write(`[${e.reason}${message}]${usage}\n`);
        conn.close();
        process.exit(e.reason === "completed" ? 0 : 1);
      }
    }
  }

  for await (const update of conn.updates) {
    if (mine === undefined) backlog.push(update);
    else show(update);
  }
  fail("wisp: the core closed the connection", 1);
}

const stdin = { listening: false, buffer: "", ended: false, wake: () => {} };

/** The next line typed or piped, or null once input has ended. */
async function readLine(): Promise<string | null> {
  if (!stdin.listening) {
    stdin.listening = true;
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk: string) => {
      stdin.buffer += chunk;
      stdin.wake();
    });
    process.stdin.on("end", () => {
      stdin.ended = true;
      stdin.wake();
    });
  }
  while (true) {
    const nl = stdin.buffer.indexOf("\n");
    if (nl !== -1 || (stdin.ended && stdin.buffer)) {
      const end = nl === -1 ? stdin.buffer.length : nl;
      const line = stdin.buffer.slice(0, end);
      stdin.buffer = stdin.buffer.slice(end + 1);
      return line;
    }
    if (stdin.ended) return null;
    await new Promise<void>((r) => {
      stdin.wake = r;
    });
  }
}

async function sessions(args: ReturnType<typeof parse>) {
  const conn = await connect(args.socket, "wisp sessions").catch(() =>
    fail("wisp is not running on this computer: start it with wisp", 1),
  );
  const { sessions } = await conn.request({ type: "list_sessions" });
  for (const s of sessions) {
    const states = s.agents.map((a) => `${a.agent}:${a.state}`).join(",");
    process.stdout.write(`${s.id}  ${new Date(s.updatedAt).toISOString()}  ${states}  ${s.cwd}  ${s.title}\n`);
  }
  conn.close();
}

async function limits(args: ReturnType<typeof parse>) {
  const conn = await connect(args.socket, "wisp limits").catch(() =>
    fail("wisp is not running on this computer: start it with wisp", 1),
  );
  process.stdout.write(
    await limitsCommand(conn, { json: args.flags["--json"] === true, refresh: args.flags["--refresh"] === true }),
  );
  conn.close();
}

async function stats(args: ReturnType<typeof parse>) {
  const conn = await connect(args.socket, "wisp stats").catch(() =>
    fail("wisp is not running on this computer: start it with wisp", 1),
  );
  const { type: _, ...answer } = await conn.request({ type: "stats" });
  const info = await conn.request({ type: "core_info" });
  conn.close();
  if (args.flags["--json"] === true) {
    process.stdout.write(`${JSON.stringify(answer)}\n`);
    return;
  }
  process.stdout.write(statsText(answer, (id) => hideEmails(profileLabel(info.profiles, id))));
}

async function stop(args: ReturnType<typeof parse>) {
  const conn = await connect(args.socket, "wisp stop").catch(() =>
    fail("wisp is not running on this computer: start it with wisp", 1),
  );
  await conn.request({ type: "shutdown" });
  await conn.closed;
}

/** Stops the running core, if any, and starts one from the code on disk. Refuses while a turn runs unless --force. */
async function restart(args: ReturnType<typeof parse>) {
  const old = await connect(args.socket, "wisp restart").catch(() => undefined);
  if (old) {
    const { sessions } = await old.request({ type: "list_sessions" });
    const busy = sessions.filter((s) =>
      s.agents.some((a) => a.waiting || a.state === "starting" || a.state === "working"),
    );
    if (busy.length && args.flags["--force"] !== true) {
      const where = busy.map((s) => `${s.id} (${s.title || s.cwd})`).join(", ");
      fail(`wisp: a turn is running in ${where}. wisp restart --force stops it.`, 1);
    }
    await old.request({ type: "shutdown" });
    await old.closed;
    for (let waited = 0; await held(args.socket); waited += 50) {
      if (waited > 10_000) fail(`wisp: the old core did not let go of ${args.socket}`, 1);
      await Bun.sleep(50);
    }
  }
  const conn = await connectOrStart(args.socket, args.data, coreCommand(args), "wisp restart");
  const from = old ? `${old.welcome.core} → ` : "";
  process.stdout.write(`core ${from}${conn.welcome.core}\n`);
  conn.close();
}

/** Whether a core still has the socket: its file is there, or its pipe answers. */
const held = async (socket: string) => (isPipe(socket) ? answers(socket) : existsSync(socket));

function coreCommand(args: ReturnType<typeof parse>): string[] {
  const passed = ["--keep-api-key", "--allow-bypass"].filter((flag) => args.flags[flag] === true);
  return [...selfCommand(), "core", "--data", args.data, "--socket", args.socket, ...passed];
}

async function ui(argv: string[], bare = false) {
  const tui = await import("./tui/main.ts");
  try {
    const flags = tui.uiFlags(argv);
    const args = parse(flags.rest);
    await tui.ui({
      ...flags,
      socket: args.socket,
      data: args.data,
      session: args.flags["--session"] as string | undefined,
      coreCommand: coreCommand(args),
      bare,
      ran: existsSync(args.data) || (await held(args.socket)),
    });
  } catch (error) {
    if (bare && process.platform === "win32") {
      await (await import("./tui/first-run-plain.ts")).holdOpen(`wisp: ${(error as Error).message}`);
    }
    fail(`wisp: ${(error as Error).message}`, 1);
  }
}

const [command, ...argv] = process.argv.slice(2);
// A program an update set aside can go once nothing runs from it (kb/update-download.md).
if (process.platform === "win32") (await import("./update/download.ts")).clearAside(process.execPath);
if (command === "relay") {
  await (await import("./relay/main.ts")).relayMain(argv);
  process.exit(0);
}
if (command === "update") {
  const socket = parse(argv).socket;
  process.exit(await (await import("./update/cli.ts")).updateCommand({ socket }));
}
if (command === "changelog") process.exit((await import("./update/cli.ts")).changelogCommand());
if (command === "version" || command === "--version") {
  const { thisCommit, thisRelease, versionLine } = await import("./update/commit.ts");
  process.stdout.write(`${versionLine(thisRelease(), thisCommit())}\n`);
  process.exit(0);
}
if (command === "mcp") {
  const out = (line: string) => process.stdout.write(`${line}\n`);
  process.exit((await import("./worker/mcp-cli.ts")).mcpCli(argv, { out }));
}
if (command === "send") {
  const out = (line: string) => process.stdout.write(`${line}\n`);
  const socket = parse([]).socket;
  process.exit(await (await import("./client/send-cli.ts")).sendCli(argv, { out, cwd: process.cwd(), socket }));
}
if (command === "keys") process.exit(await (await import("./tui/keys-cli.ts")).keysCommand());
if (command === "web") process.exit(await (await import("./web/serve.ts")).webCommand(argv));
if (command === "install") process.exit((await import("./install.ts")).installCommand(argv));
if (command === "tray") process.exit(await (await import("./tray/main.ts")).trayCommand(argv));
if (command === "join") {
  const joined = await (await import("./tui/join.ts")).joinEntry(argv);
  if (joined !== "local") process.exit(joined);
  await ui([]);
}
if (command === "worker") process.exit(await (await import("./worker/cli.ts")).workerCommand(argv));
if (command === "pair" || command === "cores") {
  const cli = await import("./client/cli.ts");
  process.exit(await (command === "pair" ? cli.pairCommand : cli.coresCommand)(argv));
}
async function importSession(args: ReturnType<typeof parse>) {
  const [file] = args.rest;
  if (!file) fail("usage: wisp import FILE [--cwd DIR] [--profile ID]");
  const conn = await connect(args.socket, "wisp import").catch(() =>
    fail("wisp is not running on this computer: start it with wisp", 1),
  );
  const cwd = args.flags["--cwd"];
  const profile = args.flags["--profile"];
  const made = await conn
    .request({
      type: "import_session",
      path: resolve(file),
      ...(typeof cwd === "string" ? { cwd: resolve(cwd) } : {}),
      ...(typeof profile === "string" ? { profile } : {}),
    })
    .catch((error: Error) => fail(error.message, 1));
  conn.close();
  const owner =
    made.owner === "adopted" ? "  now on this account" : made.owner === "unknown" ? "  account not known" : "";
  process.stdout.write(
    `${made.session.id}  ${made.session.title || "untitled"}${owner}\nopen it with wisp --session ${made.session.id}\n`,
  );
}

async function exportSession(args: ReturnType<typeof parse>) {
  const [session, file] = args.rest;
  const claude = args.flags["--claude"] === true;
  if (!session || (claude && file)) fail("usage: wisp export SESSION [FILE.wisp] | --claude");
  const conn = await connect(args.socket, "wisp export").catch(() =>
    fail("wisp is not running on this computer: start it with wisp", 1),
  );
  const path = resolve(file ?? `${session}.wisp`);
  const done = await conn
    .request(claude ? { type: "export_session", session, claude: true } : { type: "export_session", session, path })
    .catch((error: Error) => fail(error.message, 1));
  conn.close();
  process.stdout.write(`${done.command ?? done.path}\n`);
}

const ticket = async (a: ReturnType<typeof parse>) => {
  process.exit(await (await import("./worker/ticket-cli.ts")).ticketCommand(a.socket, a.flags));
};
const commands: Record<string, (args: ReturnType<typeof parse>) => Promise<void>> = {
  core,
  say,
  sessions,
  limits,
  stats,
  import: importSession,
  export: exportSession,
  stop,
  restart,
  ticket,
};
const run = command === undefined ? undefined : commands[command];
if (command === undefined && !process.stdout.isTTY) {
  process.stdout.write(`${USAGE}\n`);
} else if (command === undefined || command === "ui" || command.startsWith("--")) {
  const uiArgs = command === undefined || command === "ui" ? argv : [command, ...argv];
  await ui(uiArgs, command === undefined);
} else if (!run) {
  fail(USAGE);
} else {
  await run(parse(argv));
}
