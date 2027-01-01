// How much of the Nexus pass a gateway profile has used, read from Fireworks (kb/nexus-limits.md).
// The key, email and account id stay in this file's memory and never reach a note, a log or a client.
import type { LimitWindow } from "../protocol.ts";
import { keyExport } from "./nexus.ts";

const API = "https://api.fireworks.ai";
const WAIT_MS = 15_000;

export type NexusUsageDeps = {
  /** Prints the stored key, as `nexus key export --stored-only` does. */
  key(home: string | undefined): Promise<string>;
  fetch(url: string, init: { headers: Record<string, string>; signal: AbortSignal }): Promise<Response>;
};

/** The key and Fireworks user of each Nexus home, by `--home` (the person's own is ""). */
const held = new Map<string, { key: string; user?: string }>();

const realDeps: NexusUsageDeps = {
  async key(home) {
    const { command, args } = keyExport(home);
    const child = Bun.spawn([command, ...args], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    const timer = setTimeout(() => child.kill(), WAIT_MS);
    try {
      const out = (await new Response(child.stdout).text()).trim();
      if ((await child.exited) !== 0 || !out) throw new Error("Nexus gave no key");
      return out;
    } finally {
      clearTimeout(timer);
    }
  },
  fetch: (url, init) => fetch(url, init),
};

/** The pass and its 5-hour window. A key Fireworks refuses is asked of Nexus again, once. */
export async function nexusUsage(home: string | undefined, deps: NexusUsageDeps = realDeps): Promise<LimitWindow[]> {
  const at = home ?? "";
  for (let attempt = 0; ; attempt++) {
    let entry = held.get(at);
    if (!entry) {
      entry = { key: await deps.key(home) };
      held.set(at, entry);
    }
    try {
      return windows(await planUsage(entry, deps));
    } catch (e) {
      if (e !== REFUSED || attempt > 0) throw e;
      held.delete(at);
    }
  }
}

/** Forgets what is held for a home, as after a sign-in. */
export const forgetNexusUsage = (home: string | undefined) => held.delete(home ?? "");

const REFUSED = new Error("Fireworks refused the key");

async function planUsage(entry: { key: string; user?: string }, deps: NexusUsageDeps): Promise<unknown> {
  const get = async (path: string) => {
    const answer = await deps.fetch(`${API}${path}`, {
      headers: { Authorization: `Bearer ${entry.key}` },
      signal: AbortSignal.timeout(WAIT_MS),
    });
    if (answer.status === 401 || answer.status === 403) throw REFUSED;
    if (!answer.ok) throw new Error(`Fireworks answered ${answer.status}`);
    return answer;
  };
  if (!entry.user) {
    // The account and email come only as headers of verifyApiKey.
    const verified = await get("/verifyApiKey");
    const account = verified.headers.get("x-fireworks-account-id");
    const email = verified.headers.get("x-fireworks-developer-email");
    if (!account || !email) throw new Error("Fireworks named no account");
    const query = new URLSearchParams({ filter: `email="${email}"`, pageSize: "2" });
    const users = (await (await get(`/v1/accounts/${encodeURIComponent(account)}/users?${query}`)).json()) as {
      users?: { name?: unknown }[];
    };
    const name = users.users?.[0]?.name;
    if (typeof name !== "string" || !name.startsWith("accounts/")) throw new Error("Fireworks named no user");
    entry.user = name;
  }
  return (await get(`/v1/${entry.user}/nexusPlanUsage`)).json();
}

type Span = { endTime?: unknown; usedPercent?: unknown };

/** `usedPercent` is already in percent, kept to three places since a pass is often under 1 percent. `monthly` is the pass, however long it runs. */
export function windows(answer: unknown): LimitWindow[] {
  const a = (answer ?? {}) as { monthly?: Span; rollingWindow?: Span };
  const out: LimitWindow[] = [];
  const add = (name: string, span: Span | undefined) => {
    if (typeof span?.usedPercent !== "number") return;
    const ends = typeof span.endTime === "string" ? Date.parse(span.endTime) : Number.NaN;
    out.push({
      name,
      usedPercent: Math.round(span.usedPercent * 1000) / 1000,
      ...(Number.isFinite(ends) ? { resetsAt: ends } : {}),
    });
  };
  add("five_hour", a.rollingWindow);
  add("pass", a.monthly);
  return out;
}
