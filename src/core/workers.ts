import {
  type CoreMessage,
  FOLDERS_MAX,
  MAX_IMAGE_BYTES,
  MCP_LIMITS,
  type McpServerInfo,
  type McpToolInfo,
  type Request,
  type Result,
  type WorkChange,
  type WorkerAgent,
  type WorkerInfo,
  type WorkImage,
  type WorkOp,
  type WorkTool,
} from "../protocol.ts";
import { cleanName, printable } from "../wire/text.ts";
import type { Peer } from "./peer.ts";
import { WispError } from "./session.ts";
import { workerAgentList } from "./worker-agents.ts";

/** `data`: what a file operation brings back (transfers.ts). `image`: a picture `read` found. */
export type WorkResult = { ok: boolean; text: string; change?: WorkChange; data?: string; image?: WorkImage };

const PICTURE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** A picture as a worker may send one: a known type, base64, within the size a prompt's may be. */
export function workImage(image: unknown): WorkImage | undefined {
  const i = image as Partial<WorkImage> | undefined;
  if (typeof i !== "object" || i === null) return undefined;
  if (typeof i.mime !== "string" || !PICTURE_TYPES.includes(i.mime)) return undefined;
  if (typeof i.data !== "string" || i.data.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) return undefined;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(i.data)) return undefined;
  return { mime: i.mime, data: i.data };
}

/** The folders a worker says it lends: absolute paths, each printable, a few at most. */
export function workFolders(folders: unknown): string[] | undefined {
  if (!Array.isArray(folders) || folders.length > FOLDERS_MAX) return undefined;
  const ok = (f: unknown) =>
    typeof f === "string" &&
    f !== "" &&
    f.length <= 4096 &&
    printable(f, 4096) === f &&
    (/^[A-Za-z]:[\\/]/.test(f) || f.startsWith("/"));
  return folders.every(ok) ? [...folders] : undefined;
}

/** The most diff lines a change may carry: a larger one is dropped, its call still answered. */
export const CHANGE_LINES_MAX = 4000;

export function workChange(change: unknown): WorkChange | undefined {
  const c = change as Partial<WorkChange> | undefined;
  if (typeof c !== "object" || c === null) return undefined;
  if (typeof c.file !== "string" || c.file.length > 4096) return undefined;
  if (typeof c.created !== "boolean" || !Array.isArray(c.hunks)) return undefined;
  const num = (n: unknown) => Number.isInteger(n) && (n as number) >= 0;
  let lines = 0;
  for (const h of c.hunks) {
    if (typeof h !== "object" || h === null) return undefined;
    if (!num(h.oldStart) || !num(h.oldLines) || !num(h.newStart) || !num(h.newLines)) return undefined;
    if (!Array.isArray(h.lines)) return undefined;
    if (!h.lines.every((l) => typeof l === "string" && l.length <= 10_000)) return undefined;
    lines += h.lines.length;
  }
  if (lines > CHANGE_LINES_MAX) return undefined;
  return {
    file: c.file,
    created: c.created,
    hunks: c.hunks.map((h) => ({
      oldStart: h.oldStart,
      oldLines: h.oldLines,
      newStart: h.newStart,
      newLines: h.newLines,
      lines: [...h.lines],
    })),
  };
}

export const WORK_TOOLS: readonly WorkTool[] = ["read", "write", "edit", "glob", "grep", "run"];

export const WORK_MS = 120_000;
/** The extra a `run` gets over its own timeout. */
export const RUN_SLACK_MS = 15_000;
export const WORK_TEXT_MAX = 100_000;

type Live = {
  peer: Peer;
  info: WorkerInfo;
  calls: Map<string, (result: WorkResult) => void>;
  /** Its MCP servers' tools (kb/worker-mcp.md). */
  tools: McpToolInfo[];
  /** Its own Claude Code custom agents (kb/worker-custom-agents.md). */
  agents: WorkerAgent[];
};

const MCP_NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The tools a worker says its MCP servers offer, checked and capped, or undefined when malformed. */
export function mcpTools(tools: unknown): McpToolInfo[] | undefined {
  if (!Array.isArray(tools)) return undefined;
  const kept: McpToolInfo[] = [];
  const perServer = new Map<string, number>();
  for (const t of tools as Partial<McpToolInfo>[]) {
    if (typeof t !== "object" || t === null) return undefined;
    if (typeof t.server !== "string" || !MCP_NAME.test(t.server) || t.server.length > 40 || t.server === "wisp")
      return undefined;
    if (typeof t.name !== "string" || !MCP_NAME.test(t.name)) return undefined;
    if (t.description !== undefined && typeof t.description !== "string") return undefined;
    const schema = t.inputSchema;
    if (typeof schema !== "object" || schema === null || Array.isArray(schema) || schema.type !== "object")
      return undefined;
    if (JSON.stringify(schema).length > MCP_LIMITS.schema) return undefined;
    const n = perServer.get(t.server) ?? 0;
    if (n >= MCP_LIMITS.perServer || kept.length >= MCP_LIMITS.tools) continue;
    if (kept.some((k) => k.server === t.server && k.name === t.name)) continue;
    perServer.set(t.server, n + 1);
    kept.push({
      server: t.server,
      name: t.name,
      ...(t.description ? { description: printable(t.description, MCP_LIMITS.description) } : {}),
      inputSchema: schema,
      ...(t.readOnly === true ? { readOnly: true } : {}),
    });
  }
  return kept;
}

export type WorkersAround = {
  /** Whether the core's machine let this device take work. Asked at the offer and at each call. */
  mayWork(peer: Peer): boolean;
  changed(): void;
  note(line: string): void;
  /** Sends a worker notice to local connections, approver devices and the worker's own device. */
  tell?(message: Extract<CoreMessage, { type: "worker_joined" | "worker_left" }>, device: string): void;
  /** True the first time this device offers since it was paired. */
  firstOffer?(peer: Peer): boolean;
  /** The deadline of a call with no timeout of its own, in ms. Tests shorten it. */
  workMs?: number;
  graceMs?: number;
};

/** How long a worker may be away before it is said to have left: a reconnect blip says nothing. */
export const LEFT_GRACE_MS = 10_000;

/** What the older worker of a device is told when the same device offers from another connection. */
export const REPLACED = "this device offered a worker again from another place, which takes over: this one stops";

/** The workers connected now, one per device, by device id. */
export class Workers {
  private readonly live = new Map<string, Live>();
  /** Workers whose link went, by device, until the grace runs out or they come back. */
  private readonly away = new Map<string, { info: WorkerInfo; timer: ReturnType<typeof setTimeout> }>();

  constructor(private readonly around: WorkersAround) {}

  list(): WorkerInfo[] {
    return [...this.live.values()].map((w) => ({ ...w.info }));
  }

  /** Workers whose link went less than the grace ago. */
  awayList(): WorkerInfo[] {
    return [...this.away.values()].map((a) => ({ ...a.info }));
  }

  /** The connection a device's worker answers on now. */
  peerOf(device: string): Peer | undefined {
    return this.live.get(device)?.peer;
  }

  byName(name: string): WorkerInfo | undefined {
    const found = [...this.live.values()].find((w) => w.info.name === name);
    return found && { ...found.info };
  }

  request(peer: Peer, r: Request): Result | Promise<Result> | undefined {
    if (r.type === "offer_worker") return this.offer(peer, r);
    if (r.type === "work_done") return this.done(peer, r);
    if (r.type === "worker_folders") return this.folders(peer, r);
    if (r.type === "worker_tools") return this.toolsChanged(peer, r);
    if (r.type === "worker_mcp") return this.mcp(peer, r);
    return undefined;
  }

  private offer(peer: Peer, r: Extract<Request, { type: "offer_worker" }>): Result {
    const device = peer.device;
    if (!device || !this.around.mayWork(peer)) {
      throw new WispError(
        "forbidden",
        "this device may not take work: the core's machine can allow it with set_device worker",
      );
    }
    const name = cleanName(r.name);
    if (!name) throw new WispError("bad_request", "a worker needs a name");
    if (typeof r.os !== "string" || !/^[a-z0-9_-]{1,32}$/.test(r.os)) {
      throw new WispError("bad_request", "os is a platform name such as linux");
    }
    if (r.shell !== undefined) {
      if (typeof r.shell !== "string" || r.shell.length > 40 || printable(r.shell, 40) !== r.shell) {
        throw new WispError("bad_request", "shell is a short name");
      }
    }
    if (typeof r.root !== "string" || r.root === "" || r.root.length > 4096 || printable(r.root, 4096) !== r.root) {
      throw new WispError("bad_request", "root must be a path");
    }
    // The same device again: a worker that redialled before its old link was seen to drop, or a
    // second process of the device. The newest wins and the older is told to stop.
    const before = this.live.get(device.id);
    if (before?.peer === peer) throw new WispError("bad_request", "this connection already offers a worker");
    const taken = this.byName(name);
    if (taken && taken.device !== device.id) {
      throw new WispError("bad_request", `a worker named ${name} is already connected`);
    }
    if (before) {
      before.peer.send({ type: "worker_replaced", message: REPLACED });
      this.gone(before.peer, true);
    }
    const tools = r.tools === undefined ? [] : mcpTools(r.tools);
    if (!tools) throw new WispError("bad_request", "tools is a list of MCP tools");
    const agents = r.agents === undefined ? [] : workerAgentList(r.agents);
    if (!agents) throw new WispError("bad_request", "agents is a list of agent definitions");
    const folders = r.folders === undefined ? [] : workFolders(r.folders);
    if (!folders) throw new WispError("bad_request", `folders is a list of at most ${FOLDERS_MAX} absolute paths`);
    const info: WorkerInfo = {
      name,
      os: r.os,
      root: r.root,
      device: device.id,
      ...(r.shell ? { shell: r.shell } : {}),
      ...(folders.length ? { folders } : {}),
    };
    const back = this.away.get(device.id);
    if (back) clearTimeout(back.timer);
    this.away.delete(device.id);
    this.live.set(device.id, { peer, info, calls: new Map(), tools, agents });
    this.around.note(`worker ${name} offered by device ${printable(device.name)}`);
    const first = this.around.firstOffer?.(peer) ?? false;
    // The same worker again after a blip, or a link it replaced, is no news.
    const same = (b?: WorkerInfo) => b !== undefined && b.name === name && b.root === r.root;
    if (first || !(same(back?.info) || same(before?.info))) {
      this.around.tell?.({ type: "worker_joined", name, os: r.os, root: r.root, device: device.id, first }, device.id);
    }
    this.around.changed();
    return { type: "done" };
  }

  private done(peer: Peer, r: Extract<Request, { type: "work_done" }>): Result {
    const w = peer.device && this.live.get(peer.device.id);
    const settle = w && w.peer === peer && typeof r.call === "string" ? w.calls.get(r.call) : undefined;
    if (!settle) throw new WispError("bad_request", "no call waits under that id: it may have run out of time");
    if (typeof r.ok !== "boolean" || typeof r.text !== "string") {
      throw new WispError("bad_request", "work_done needs ok and text");
    }
    const change = r.ok ? workChange(r.change) : undefined;
    let text = r.text;
    if (text.length > WORK_TEXT_MAX) text = `${text.slice(0, WORK_TEXT_MAX)}\n[cut: the answer was longer]`;
    const data = typeof r.data === "string" ? r.data : undefined;
    const image = r.ok ? workImage(r.image) : undefined;
    settle({
      ok: r.ok,
      text,
      ...(change ? { change } : {}),
      ...(data !== undefined ? { data } : {}),
      ...(image ? { image } : {}),
    });
    return { type: "done" };
  }

  /** The person at the worker lent another folder or took one back. Only its own worker's list. */
  private folders(peer: Peer, r: Extract<Request, { type: "worker_folders" }>): Result {
    const w = peer.device && this.live.get(peer.device.id);
    if (!w || w.peer !== peer) throw new WispError("bad_request", "this connection offers no worker");
    const folders = workFolders(r.folders);
    if (!folders) throw new WispError("bad_request", `folders is a list of at most ${FOLDERS_MAX} absolute paths`);
    const { folders: _, ...rest } = w.info;
    w.info = { ...rest, ...(folders.length ? { folders } : {}) };
    this.around.note(`worker ${w.info.name} lends ${folders.length + 1} folders`);
    this.around.changed();
    return { type: "done" };
  }

  private toolsChanged(peer: Peer, r: Extract<Request, { type: "worker_tools" }>): Result {
    const w = peer.device && this.live.get(peer.device.id);
    if (!w || w.peer !== peer) throw new WispError("bad_request", "this connection offers no worker");
    const tools = mcpTools(r.tools);
    if (!tools) throw new WispError("bad_request", "tools is a list of MCP tools");
    w.tools = tools;
    this.around.note(`worker ${w.info.name} offers ${tools.length} MCP tools`);
    return { type: "done" };
  }

  /** A device's own servers, listed or turned on or off by its own worker. Never another's. */
  private async mcp(peer: Peer, r: Extract<Request, { type: "worker_mcp" }>): Promise<Result> {
    const w = peer.device && this.live.get(peer.device.id);
    if (!w) throw new WispError("forbidden", "only a device that lends a folder now has MCP servers here");
    if (!["list", "on", "off"].includes(r.action)) throw new WispError("bad_request", "action is list, on or off");
    if (r.action !== "list" && (typeof r.server !== "string" || !MCP_NAME.test(r.server))) {
      throw new WispError("bad_request", "server is the name of one of its MCP servers");
    }
    const done = await this.call(w.info.device, w.info.root, "mcp", { action: r.action, server: r.server });
    if (!done.ok) throw new WispError("bad_request", done.text);
    let servers: McpServerInfo[] = [];
    try {
      servers = JSON.parse(done.data ?? "[]") as McpServerInfo[];
    } catch {}
    return { type: "mcp_servers", servers: Array.isArray(servers) ? servers.slice(0, 50) : [] };
  }

  /** The tools of a device's worker's MCP servers, now. */
  toolsOf(device: string): McpToolInfo[] {
    return [...(this.live.get(device)?.tools ?? [])];
  }

  /** The custom agents of a device's worker, as it offered them. */
  agentsOf(device: string): WorkerAgent[] {
    return [...(this.live.get(device)?.agents ?? [])];
  }

  /** The folders a device's worker lends beside its root, now. */
  foldersOf(device: string): string[] {
    return [...(this.live.get(device)?.info.folders ?? [])];
  }

  /** A connection closed: its worker goes and its calls fail. `worker_left` waits out the grace. */
  gone(peer: Peer, replaced = false): void {
    for (const [id, w] of this.live) {
      if (w.peer !== peer) continue;
      this.live.delete(id);
      const text = `The worker ${w.info.name} disconnected before it answered. Whether the call ran there is unknown.`;
      for (const settle of w.calls.values()) settle({ ok: false, text });
      this.around.note(`worker ${w.info.name} gone`);
      if (!replaced) {
        const timer = setTimeout(() => {
          this.away.delete(id);
          this.around.tell?.({ type: "worker_left", name: w.info.name, device: id }, id);
        }, this.around.graceMs ?? LEFT_GRACE_MS);
        this.away.set(id, { info: w.info, timer });
      }
      this.around.changed();
    }
  }

  /** The core stops: no notice is said after. */
  stop(): void {
    for (const a of this.away.values()) clearTimeout(a.timer);
    this.away.clear();
  }

  /** Runs `tool` on the worker of `device` in `cwd`. Always resolves: a failure is text the agent reads. */
  call(device: string, cwd: string, tool: WorkOp, input: Record<string, unknown>): Promise<WorkResult> {
    const w = this.live.get(device);
    if (!w) {
      return Promise.resolve({
        ok: false,
        text: "The worker for this session is not connected now. Its link may have dropped: it takes calls again as soon as it is back, so try again in a while or ask the person to check it.",
      });
    }
    if (!this.around.mayWork(w.peer)) {
      this.gone(w.peer);
      return Promise.resolve({ ok: false, text: "The worker for this session may no longer take work." });
    }
    let asked = 0;
    if (tool === "run" && typeof input.timeout === "number") {
      asked = Math.min(Math.max(input.timeout, 1000), 600_000) + RUN_SLACK_MS;
    }
    const ms = Math.max(asked, this.around.workMs ?? WORK_MS);
    const call = crypto.randomUUID();
    return new Promise<WorkResult>((resolve) => {
      const within = ms >= 1000 ? `${Math.round(ms / 1000)} s` : `${ms} ms`;
      const timer = setTimeout(() => {
        settle({
          ok: false,
          text: `The worker ${w.info.name} did not answer within ${within}. Whether the call ran there is unknown.`,
        });
      }, ms);
      const settle = (result: WorkResult) => {
        clearTimeout(timer);
        w.calls.delete(call);
        resolve(result);
      };
      w.calls.set(call, settle);
      w.peer.send({ type: "work", call, cwd, tool, input });
    });
  }
}
