// A `codex app-server` process and its protocol: JSON-RPC without the `jsonrpc` field, one message
// a line, requests in both directions (kb/codex-app-server.md).
import { codexProgram } from "../codex-program.ts";

export type Incoming = {
  id?: number | string;
  method?: string;
  // biome-ignore lint/suspicious/noExplicitAny: each method has its own shape, read where it is handled
  params?: any;
  result?: unknown;
  error?: { code?: number; message?: string };
};

/** The lines to and from a process. Tests give their own in place of Codex. */
export type Transport = { send(message: object): void; close(): void };
export type StartTransport = (o: {
  env: Record<string, string | undefined>;
  cwd: string;
  /** Puts the command in a unit of its own. */
  place(command: string[]): string[];
  receive(message: Incoming): void;
  /** Once, when the process is gone. `why` is the end of its error output. */
  ended(why: string): void;
}) => Transport;

export type LinkOptions = {
  env: Record<string, string | undefined>;
  cwd: string;
  place?(command: string[]): string[];
  /** Tests give their own Codex. */
  start?: StartTransport;
  notified?(method: string, params: NonNullable<Incoming["params"]>): void;
  /** A request of Codex's own, answered with what this gives. */
  asked?(method: string, params: NonNullable<Incoming["params"]>): Promise<unknown>;
  ended?(why: string): void;
};

/** A request Codex refused. `code` is JSON-RPC's. */
export class CodexError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message);
  }
}

const NO_SUCH_METHOD = [-32601, -32600];

/** Whether an error says this Codex does not know the method at all. */
export const unknownMethod = (error: unknown) =>
  error instanceof CodexError &&
  NO_SUCH_METHOD.includes(error.code ?? 0) &&
  /unknown variant|method not found/i.test(error.message);

const KILL_MS = 2_000;

/** Codex as a child process. It ends by itself when its input closes. */
const spawnCodex: StartTransport = (o) => {
  const program = codexProgram();
  if (!program) throw new Error("Codex is not installed. Install it, then send the prompt again.");
  const child = Bun.spawn(o.place([program, "app-server"]), {
    cwd: o.cwd,
    env: o.env,
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  let tail = "";
  const errors = (async () => {
    const text = new TextDecoder();
    for await (const chunk of child.stderr) tail = (tail + text.decode(chunk, { stream: true })).slice(-2000);
  })();
  const read = (async () => {
    const text = new TextDecoder();
    let rest = "";
    for await (const chunk of child.stdout) {
      const lines = (rest + text.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        const message = parse(line);
        if (message) o.receive(message);
      }
    }
  })();
  void Promise.allSettled([read, errors, child.exited]).then(() => o.ended(tail.trim()));
  return {
    send(message) {
      child.stdin.write(`${JSON.stringify(message)}\n`);
      child.stdin.flush();
    },
    close() {
      child.stdin.end();
      const timer = setTimeout(() => child.kill(), KILL_MS);
      void child.exited.then(() => clearTimeout(timer));
    },
  };
};

function parse(line: string): Incoming | undefined {
  try {
    return line.trim() ? (JSON.parse(line) as Incoming) : undefined;
  } catch {
    return undefined;
  }
}

export type CodexLink = ReturnType<typeof openLink>;

/** Starts Codex and says hello. Requests wait for that by themselves. */
export function openLink(o: LinkOptions) {
  const waiting = new Map<number, { resolve(result: unknown): void; reject(error: Error): void }>();
  let next = 0;
  let over: string | undefined;
  let finish: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const transport = (o.start ?? spawnCodex)({
    env: o.env,
    cwd: o.cwd,
    place: o.place ?? ((command) => command),
    receive,
    ended(why) {
      over = why || "the Codex process ended";
      for (const w of waiting.values()) w.reject(new CodexError(over));
      waiting.clear();
      finish();
      o.ended?.(why);
    },
  });

  function receive(message: Incoming) {
    const { id, method, params } = message;
    if (method === undefined) {
      const w = typeof id === "number" ? waiting.get(id) : undefined;
      if (!w) return;
      waiting.delete(id as number);
      if (message.error) w.reject(new CodexError(message.error.message ?? "Codex refused", message.error.code));
      else w.resolve(message.result);
      return;
    }
    if (id === undefined) {
      o.notified?.(method, params ?? {});
      return;
    }
    const unanswered = () => Promise.reject(new Error(`wisp does not answer ${method}`));
    (o.asked ?? unanswered)(method, params ?? {}).then(
      (result) => send({ id, result }),
      (error: Error) => send({ id, error: { code: -32601, message: error.message } }),
    );
  }

  function send(message: object) {
    if (over !== undefined) return;
    try {
      transport.send(message);
    } catch {
      // The process is on its way out: `ended` says so.
    }
  }

  function ask<T>(method: string, params: unknown): Promise<T> {
    if (over !== undefined) return Promise.reject(new CodexError(over));
    const id = ++next;
    return new Promise<T>((resolve, reject) => {
      waiting.set(id, { resolve: resolve as (result: unknown) => void, reject });
      send({ id, method, params });
    });
  }

  const hello = ask("initialize", {
    clientInfo: { name: "wisp", title: "wisp", version: "1" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  }).then(() => send({ method: "initialized", params: {} }));
  hello.catch(() => {});

  return {
    async request<T>(method: string, params: unknown = {}): Promise<T> {
      await hello;
      return ask<T>(method, params);
    },
    close: () => transport.close(),
    /** Resolves once the process is gone. */
    done,
  };
}
