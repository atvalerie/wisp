import type { Incoming, StartTransport } from "../../src/core/codex-link.ts";
import type { DriverContext, DriverOutput } from "../../src/core/driver.ts";

type Answer = (params: any) => unknown;

/** Codex's app-server in this process: it answers as told, and a test plays its events. */
export function fakeCodex(answers: Record<string, Answer> = {}) {
  const requests: { method: string; params: any }[] = [];
  const replies = new Map<number, (m: Incoming) => void>();
  let live: Parameters<StartTransport>[0] | undefined;
  let asked = 0;
  let turns = 0;
  const own: Record<string, Answer> = {
    initialize: () => ({}),
    "account/read": () => ({
      account: { type: "chatgpt", email: "ann@example.com", planType: "pro" },
      requiresOpenaiAuth: true,
    }),
    "config/read": () => ({ config: {} }),
    "thread/start": () => opened("t1"),
    "thread/resume": (p) => opened(p.threadId),
    "turn/start": () => ({ turn: { id: `turn${++turns}`, status: "inProgress" } }),
    "turn/interrupt": () => ({}),
    "thread/compact/start": () => ({}),
    "model/list": () => ({
      data: [
        MODEL,
        {
          ...MODEL,
          id: "gpt-small",
          model: "gpt-small",
          isDefault: false,
          supportedReasoningEfforts: [{ reasoningEffort: "low" }],
          defaultReasoningEffort: "low",
        },
      ],
    }),
    "skills/list": () => ({
      data: [{ skills: [{ name: "tidy", description: "Tidies", path: "/s/SKILL.md", enabled: true }] }],
    }),
    ...answers,
  };
  const start: StartTransport = (o) => {
    live = o;
    return {
      send(message) {
        const m = message as Incoming;
        if (m.method === undefined) return replies.get(m.id as number)?.(m);
        if (m.id === undefined) return;
        requests.push({ method: m.method, params: m.params });
        queueMicrotask(() => {
          try {
            const answer = own[m.method!];
            if (!answer)
              throw Object.assign(new Error(`Invalid request: unknown variant \`${m.method}\``), { code: -32600 });
            o.receive({ id: m.id!, result: answer(m.params) });
          } catch (error) {
            const { code = -32000, message } = error as Error & { code?: number };
            o.receive({ id: m.id!, error: { code, message } });
          }
        });
      },
      close: () => queueMicrotask(() => o.ended("")),
    };
  };
  const notify = (method: string, params: object) => live!.receive({ method, params: { threadId: "t1", ...params } });
  return {
    start,
    requests,
    notify,
    /** The last request of a method. */
    last: (method: string) => requests.findLast((r) => r.method === method)?.params,
    count: (method: string) => requests.filter((r) => r.method === method).length,
    env: () => live!.env,
    /** A request of Codex's own: what wisp answers it. */
    ask: (method: string, params: object) =>
      new Promise<any>((resolve) => {
        const id = 1000 + ++asked;
        replies.set(id, (m) => resolve(m.error ? { error: m.error } : m.result));
        live!.receive({ id, method, params: { threadId: "t1", ...params } });
      }),
    item(item: { id: string; type: string; [key: string]: unknown }, extra: object = {}) {
      notify("item/started", { item: { ...item, ...(item.status ? { status: "inProgress" } : {}) }, ...extra });
      notify("item/completed", { item, ...extra });
    },
    started: () => notify("turn/started", { turn: { id: `turn${turns}`, status: "inProgress" } }),
    done: (turn: object = {}) =>
      notify("turn/completed", { turn: { id: `turn${turns}`, status: "completed", durationMs: 5, ...turn } }),
    die: (why: string) => live!.ended(why),
  };
}

export const MODEL = {
  id: "gpt-big",
  model: "gpt-big",
  displayName: "GPT Big",
  description: "The big one",
  isDefault: true,
  defaultReasoningEffort: "medium",
  supportedReasoningEfforts: [{ reasoningEffort: "medium" }, { reasoningEffort: "high" }],
};

export const opened = (id: string, more: object = {}) => ({
  thread: { id },
  model: "gpt-big",
  approvalPolicy: "on-request",
  approvalsReviewer: "user",
  sandbox: { type: "readOnly", networkAccess: false },
  reasoningEffort: null,
  ...more,
});

/** A driver's context whose output is kept, with a wait for one of it. */
export function heard(dir: string, more: Partial<DriverContext> = {}) {
  const out: DriverOutput[] = [];
  const kept: string[] = [];
  const ctx: DriverContext = {
    session: "s1",
    agent: "a1",
    cwd: dir,
    blobs: `${dir}/blobs`,
    chosen: {},
    remember: (id) => kept.push(id),
    emit: (o) => out.push(o),
    profileSpec: (id) => ({ id, agent: "codex", dir: `${dir}/${id}` }),
    ...more,
  };
  const all = <T extends DriverOutput["type"]>(type: T) =>
    out.filter((o): o is Extract<DriverOutput, { type: T }> => o.type === type);
  return { ctx, out, kept, all };
}

export async function until<T>(what: () => T | undefined | false, ms = 2000): Promise<T> {
  for (const end = Date.now() + ms; Date.now() < end; await Bun.sleep(1)) {
    const got = what();
    if (got) return got;
  }
  throw new Error(`timed out waiting for ${what}`);
}
