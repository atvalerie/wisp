// Free of Node and Bun: the web client runs it in a browser.
import {
  type CoreMessage,
  type ErrorCode,
  type LimitWindow,
  MAX_LINE,
  PROTOCOL,
  type RequestBody,
  type Result,
} from "../protocol.ts";

export type Update = Extract<
  CoreMessage,
  { type: "event" | "delta" | "outline" | "subagent_progress" | "subagent_context" }
>;
/** Pushed to every client. An `error` with no `id` answers no request, as a line the core would not read. */
export type Status = Extract<
  CoreMessage,
  {
    type:
      | "session"
      | "session_deleted"
      | "limits"
      | "standing"
      | "agent_defaults"
      | "profiles"
      | "core_info"
      | "error"
      | "devices"
      | "device_paired"
      | "introduced"
      | "worker_joined"
      | "worker_left"
      | "worker_replaced"
      | "note"
      | "pools"
      | "my_pools"
      | "my_folders"
      | "guest_refused"
      | "file_offer"
      | "file_request"
      | "file_offer_ended"
      | "file_progress"
      | "session_notes"
      | "session_note"
      | "session_note_edit"
      | "session_note_agent"
      | "session_note_deleted"
      | "draft";
  }
>;
export type AgentDefaults = Extract<CoreMessage, { type: "agent_defaults" }>;
type Welcome = Extract<CoreMessage, { type: "welcome" }>;

type ResultFor<T extends RequestBody["type"]> = T extends "list_sessions"
  ? Extract<Result, { type: "sessions" }>
  : T extends "list_guest_accounts"
    ? Extract<Result, { type: "guest_accounts" }>
    : T extends "create_session"
      ? Extract<Result, { type: "session" }>
      : T extends "make_folder"
        ? Extract<Result, { type: "folder" }>
        : T extends "prompt"
          ? Extract<Result, { type: "prompted" | "queued" }>
          : T extends "agent_options"
            ? Extract<Result, { type: "agent_options" }>
            : T extends "list_files"
              ? Extract<Result, { type: "files" }>
              : T extends "core_info"
                ? Extract<Result, { type: "core_info" }>
                : T extends "read_image"
                  ? Extract<Result, { type: "image" }>
                  : T extends "introduce"
                    ? Extract<Result, { type: "introduction" }>
                    : T extends "refresh_limits"
                      ? Extract<Result, { type: "refreshing" }>
                      : T extends "list_notes"
                        ? Extract<Result, { type: "notes" }>
                        : T extends "worker_mcp" | "core_mcp"
                          ? Extract<Result, { type: "mcp_servers" }>
                          : T extends "send_file"
                            ? Extract<Result, { type: "sending" }>
                            : T extends "list_guest_limits"
                              ? Extract<Result, { type: "guest_limits" }>
                              : T extends "stats"
                                ? Extract<Result, { type: "stats" }>
                                : T extends "list_pools"
                                  ? Extract<Result, { type: "pools" }>
                                  : T extends "set_pool"
                                    ? Extract<Result, { type: "pool" }>
                                    : T extends "create_session_note"
                                      ? Extract<Result, { type: "session_note" }>
                                      : T extends "edit_session_note"
                                        ? Extract<Result, { type: "session_note_edited" | "session_note_behind" }>
                                        : T extends "share_link"
                                          ? Extract<Result, { type: "link" }>
                                          : T extends "share_with" | "list_shares"
                                            ? Extract<Result, { type: "shares" }>
                                            : T extends "list_devices"
                                              ? Extract<Result, { type: "devices" }>
                                              : T extends "rewind_points"
                                                ? Extract<Result, { type: "rewind_points" }>
                                                : T extends "import_session"
                                                  ? Extract<Result, { type: "imported" }>
                                                  : T extends "export_session"
                                                    ? Extract<Result, { type: "exported" }>
                                                    : T extends "import_choices"
                                                      ? Extract<Result, { type: "import_choices" }>
                                                      : Extract<Result, { type: "done" }>;

export class CoreError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Each `send` is one whole JSON line, without its newline. `greeted`: the transport sent the hello
 * itself, as the encrypted channel does.
 */
export type Lines = { send(line: string): void; close(): void; greeted?: boolean };

/** The core does not know this device (a `forbidden` before the welcome). Dialling again will not help. */
export class Unpaired extends Error {}

/** Opens a line stream to a core, calls `line` with each whole line, then `closed` once. */
export type Dial = (on: { line(line: string): void; closed(reason?: string): void }) => Promise<Lines>;

export type Connection = {
  welcome: Welcome;
  /** Differs from `welcome.core` when the core runs other code. */
  build: string;
  request<T extends RequestBody>(body: T): Promise<ResultFor<T["type"]>>;
  /** Events and deltas in the order the core sent them. One reader. */
  updates: AsyncIterable<Update>;
  /** Pushes in the order the core sent them. One reader. */
  status: AsyncIterable<Status>;
  /** Per backend, from whichever profile reported last. Kept current whether or not `status` is read. */
  limits: Record<string, LimitWindow[]>;
  profileLimits: Record<string, LimitWindow[]>;
  agentDefaults: Record<string, AgentDefaults>;
  close(): void;
  closed: Promise<string | undefined>;
};

/** How long a core that took the connection may take to welcome it before the client dials again. */
export const WELCOME_MS = 15_000;
export const SILENT = "the core did not answer";

export async function connectOver(
  dial: Dial,
  client = "wisp",
  build = "",
  welcomeMs = WELCOME_MS,
): Promise<Connection> {
  const pending = new Map<number, { resolve(r: Result): void; reject(e: Error): void }>();
  const updates = stream<Update>();
  const status = stream<Status>();
  const limits: Record<string, LimitWindow[]> = {};
  const profileLimits: Record<string, LimitWindow[]> = {};
  const agentDefaults: Record<string, AgentDefaults> = {};
  let ended = false;
  let welcomed = false;
  let nextId = 1;
  const encoder = new TextEncoder();
  let greet!: { resolve(w: Welcome): void; reject(e: Error): void };
  const greeting = new Promise<Welcome>((resolve, reject) => {
    greet = { resolve, reject };
  });
  let onClosed!: (reason?: string) => void;
  const closed = new Promise<string | undefined>((r) => {
    onClosed = r;
  });

  function parse(line: string): CoreMessage {
    try {
      const m = JSON.parse(line);
      return m && typeof m === "object" && typeof m.type === "string" ? m : ({ type: "unknown" } as never);
    } catch {
      return { type: "unknown" } as never;
    }
  }

  function receive(message: CoreMessage) {
    if ((message as { type: string }).type === "unknown" || message.type === "pong") return;
    if (message.type === "welcome") {
      welcomed = true;
      return greet.resolve(message);
    }
    if (message.type === "reply" || (message.type === "error" && message.id !== undefined)) {
      const waiter = pending.get(message.id!);
      pending.delete(message.id!);
      if (message.type === "reply") waiter?.resolve(message.result);
      else waiter?.reject(new CoreError(message.code, message.message));
      return;
    }
    if (message.type === "error" && !welcomed)
      return greet.reject(
        message.code === "forbidden" ? new Unpaired(message.message) : new CoreError(message.code, message.message),
      );
    if (message.type === "pending" && !welcomed)
      return greet.reject(new Unpaired("the core does not know this device: it waits to be approved"));
    if (message.type === "limits") {
      limits[message.backend] = message.windows;
      profileLimits[message.profile] = message.windows;
    }
    if (message.type === "agent_defaults") {
      // One agent's at a time: the one a new session starts with.
      for (const backend of Object.keys(agentDefaults)) delete agentDefaults[backend];
      agentDefaults[message.backend] = message;
    }
    if (message.type === "event" || message.type === "delta" || message.type === "outline") updates.push(message);
    else status.push(message as Status);
  }

  function end(reason?: string) {
    if (ended) return;
    ended = true;
    const error = new CoreError("internal", "the connection to the core closed");
    greet.reject(error);
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
    updates.end();
    status.end();
    onClosed(reason);
  }

  const lines = await dial({ line: (line) => receive(parse(line)), closed: end });
  if (!lines.greeted) lines.send(JSON.stringify({ type: "hello", protocol: PROTOCOL, client }));
  const late = setTimeout(
    () => greet.reject(new Error(`${SILENT}: no welcome within ${Math.round(welcomeMs / 1000)} s`)),
    welcomeMs,
  );
  const welcome = await greeting
    .catch((error: Error) => {
      lines.close();
      throw error;
    })
    .finally(() => clearTimeout(late));

  return {
    welcome,
    build,
    request(body) {
      const id = nextId++;
      return new Promise((resolve, reject) => {
        if (ended) return reject(new CoreError("internal", "the connection to the core closed"));
        const line = JSON.stringify({ ...body, id });
        // The core cannot say which request a line it would not read was: refuse it here instead.
        if (encoder.encode(line).length > MAX_LINE)
          return reject(new CoreError("too_large", `a message may be at most ${MAX_LINE} bytes`));
        pending.set(id, { resolve: resolve as (r: Result) => void, reject });
        lines.send(line);
      });
    },
    updates,
    status,
    limits,
    profileLimits,
    agentDefaults,
    close: () => lines.close(),
    closed,
  };
}

function stream<T>(): AsyncIterable<T> & { push(item: T): void; end(): void } {
  const items: T[] = [];
  let ended = false;
  let wake: (() => void) | undefined;
  return {
    push(item) {
      items.push(item);
      wake?.();
    },
    end() {
      ended = true;
      wake?.();
    },
    async *[Symbol.asyncIterator]() {
      while (true) {
        if (items.length) yield items.shift()!;
        else if (ended) return;
        else
          await new Promise<void>((r) => {
            wake = r;
          });
      }
    },
  };
}
