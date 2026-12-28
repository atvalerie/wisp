import { hostname } from "node:os";
import { KeyMismatch } from "../client/channel.ts";
import { type Connection, CoreError, Unpaired } from "../client/connection.ts";
import { dialFailure, knownFailure, retryAfter } from "../client/failures.ts";
import type { CoreMessage, WorkOp } from "../protocol.ts";
import { readAgents } from "./agents.ts";
import { Lent } from "./lent.ts";
import type { McpHub } from "./mcp.ts";
import { runTool, shellName } from "./tools.ts";
import { FILE_OPS, type FileHandlers, WorkerFiles } from "./transfer.ts";

type Work = Extract<CoreMessage, { type: "work" }>;
/** `name`: the worker's name, this device's name at the core when left out. */
/** `lent`: the folders lent, `root` first, kept by whoever lets the person here add one. */
/** `mcp`: this computer's own MCP servers, whose tools its sessions get (kb/worker-mcp.md). */
type Opts = {
  name?: string;
  root: string;
  lent?: Lent;
  mcp?: McpHub;
  note?(line: string): void;
  files?: FileHandlers;
};

export const OS = process.platform;

/** Dialling again would not help. */
export class Refused extends Error {}

/** Offers this machine and answers each `work` until the connection closes. Throws `Refused` when turned down. */
export async function serveWorker(
  conn: Connection,
  opts: Opts,
  offered?: (name: string) => void,
): Promise<string | undefined> {
  const name = opts.name ?? conn.welcome.device?.name ?? hostname();
  const lent = opts.lent ?? new Lent(opts.root);
  const folders = lent.added;
  const tools = opts.mcp?.tools() ?? [];
  const agents = readAgents(opts.root);
  try {
    await conn.request({
      type: "offer_worker",
      name,
      os: OS,
      root: opts.root,
      shell: shellName(),
      ...(folders.length ? { folders } : {}),
      ...(tools.length ? { tools } : {}),
      ...(agents.length ? { agents } : {}),
    });
  } catch (error) {
    conn.close();
    if (error instanceof CoreError) throw new Refused(`this folder was not taken: ${error.message}`);
    throw error;
  }
  offered?.(name);
  let replaced: string | undefined;
  const files = new WorkerFiles(lent, opts.files ?? {}, conn.welcome.reach === "all");
  const unwatch = lent.onChange((now) => {
    conn.request({ type: "worker_folders", folders: now }).catch(() => {});
  });
  const unmcp = opts.mcp?.onChange((now) => {
    conn.request({ type: "worker_tools", tools: now }).catch(() => {});
  });
  void (async () => {
    // `work` is not one of the client's status types: it arrives there as any other push does.
    for await (const pushed of conn.status) {
      const m = pushed as unknown as CoreMessage;
      if (m.type === "work") void answer(conn, opts, lent, m, files);
      if (m.type === "file_offer") void takes(conn, files, m);
      if (m.type === "file_request") void gives(conn, files, m);
      if (m.type === "file_progress" && (m.to === name || m.from === name)) opts.files?.progress?.(m);
      if (m.type === "worker_replaced") {
        replaced = m.message;
        conn.close();
      }
    }
  })();
  const why = await conn.closed;
  unwatch();
  unmcp?.();
  files.close();
  if (replaced) throw new Refused(replaced);
  return why;
}

async function takes(conn: Connection, files: WorkerFiles, offer: Parameters<WorkerFiles["offer"]>[0]) {
  const accept = await files.offer(offer);
  await conn.request({ type: "file_answer", transfer: offer.transfer, accept }).catch(() => {});
}

async function gives(conn: Connection, files: WorkerFiles, r: Parameters<WorkerFiles["request"]>[0]) {
  const accept = await files.request(r);
  await conn.request({ type: "file_answer", transfer: r.transfer, accept }).catch(() => {});
}

async function answer(conn: Connection, opts: Opts, lent: Lent, m: Work, files: WorkerFiles) {
  const input = m.input && typeof m.input === "object" ? m.input : {};
  const file = (FILE_OPS as readonly string[]).includes(m.tool);
  if (!file) opts.note?.(`${m.tool} ${describe(m.tool, input)}`);
  let result: Awaited<ReturnType<typeof runTool>> & { data?: string };
  if (file) result = await files.run(m.tool as (typeof FILE_OPS)[number], m.cwd, input);
  else if (m.tool === "mcp_call" || m.tool === "mcp") result = await mcpWork(opts.mcp, m.tool, input);
  else result = await runTool(lent.all, m.cwd, m.tool, input);
  try {
    await conn.request({ type: "work_done", call: m.call, ...result });
  } catch (error) {
    // Too late, or the link went: the core already failed the call.
    opts.note?.(`answer not taken: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** A tool of this computer's MCP servers, or the servers listed or turned on or off. */
async function mcpWork(
  hub: McpHub | undefined,
  op: "mcp_call" | "mcp",
  input: Record<string, unknown>,
): Promise<{ ok: boolean; text: string; data?: string }> {
  if (!hub) return { ok: false, text: "this computer runs no MCP servers for wisp" };
  if (op === "mcp_call") {
    const r = await hub.call(String(input.server ?? ""), String(input.tool ?? ""), input.arguments);
    return { ok: r.ok, text: "", data: JSON.stringify(r.blocks) };
  }
  try {
    const name = String(input.server ?? "");
    // A list reads the config again, so a server added with /mcp or `wisp mcp` starts without a restart.
    if (input.action === "list") void hub.refresh().catch(() => {});
    const servers = input.action === "list" ? hub.list() : await hub.turn(name, input.action === "on");
    return { ok: true, text: "", data: JSON.stringify(servers) };
  } catch (error) {
    return { ok: false, text: (error as Error).message };
  }
}

function describe(tool: WorkOp, input: Record<string, unknown>): string {
  const main = tool === "run" ? input.command : (input.file_path ?? input.pattern ?? input.name);
  return String(main ?? "")
    .split("\n")[0]!
    .slice(0, 120);
}

export async function keepServing(
  dial: () => Promise<Connection>,
  opts: Opts & { core: string; sleep?(ms: number): Promise<void>; stop?: AbortSignal },
): Promise<string> {
  const note = opts.note ?? (() => {});
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  for (let attempt = 0; !opts.stop?.aborted; attempt++) {
    let why: string | undefined;
    try {
      const conn = await dial();
      opts.stop?.addEventListener("abort", () => conn.close(), { once: true });
      const closed = await serveWorker(conn, opts, (name) => {
        attempt = 0;
        note(`connected to ${opts.core}: ${opts.root} is shared as ${name}`);
      });
      why = knownFailure(closed)?.text ?? closed ?? "the link closed";
    } catch (error) {
      if (error instanceof Unpaired) return `${opts.core} does not know this device any more: ${error.message}`;
      if (error instanceof KeyMismatch || error instanceof Refused) return error.message;
      why = dialFailure(error instanceof Error ? error.message : String(error)).text;
    }
    if (opts.stop?.aborted) break;
    const backoff = Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5));
    const wait = retryAfter(dialFailure(why), backoff);
    note(`link to ${opts.core} lost (${why}): trying again in ${Math.round(wait / 1000)} s`);
    await sleep(wait);
  }
  return "stopped";
}
