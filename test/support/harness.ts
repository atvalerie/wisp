import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { type Connection, connect, type Status, type Update } from "../../src/client/connection.ts";
import { type Core, type CoreOptions, startCore } from "../../src/core/server.ts";
import type { Event } from "../../src/protocol.ts";
import { fakeFactory } from "./fake.ts";

export function tempDir(): { path: string; [Symbol.dispose](): void } {
  const path = mkdtempSync(join(tmpdir(), "wisp-"));
  return { path, [Symbol.dispose]: () => rmSync(path, { recursive: true, force: true }) };
}

export type FakeCore = Awaited<ReturnType<typeof startFake>>;

/** A core in this process with scripted drivers, its data and socket in a temp folder. */
export async function startFake(dir: string, extra: Partial<CoreOptions> = {}) {
  const data = join(dir, "data");
  const socket =
    process.platform === "win32"
      ? `\\\\.\\pipe\\${basename(dir)}-${crypto.randomUUID()}`
      : join(dir, "run", "core.sock");
  if (socket.length > 100) throw new Error(`socket path too long: ${socket}`);
  const factory = fakeFactory();
  const notes: string[] = [];
  // No snapshots unless a test asks for them with `git`: each would run git before every prompt.
  const core: Core = await startCore({
    data,
    socket,
    makeDriver: factory,
    note: (line) => notes.push(line),
    git: null,
    ...extra,
  });
  return { core, data, socket, factory, notes, client: () => watch(connect(socket, "test")) };
}

export type Watched = Connection & {
  seen: Update[];
  statuses: Status[];
  events(): Event[];
  waitFor(match: (u: Update) => boolean, timeout?: number): Promise<Update>;
};

/** Reads a connection's updates in the background so a test can wait for one. */
export async function watch(connecting: Promise<Connection>): Promise<Watched> {
  const conn = await connecting;
  const seen: Update[] = [];
  const statuses: Status[] = [];
  void (async () => {
    for await (const status of conn.status) statuses.push(status);
  })();
  const waiters: { match(u: Update): boolean; resolve(u: Update): void }[] = [];
  void (async () => {
    for await (const update of conn.updates) {
      seen.push(update);
      for (const w of waiters.splice(0))
        if (w.match(update)) w.resolve(update);
        else waiters.push(w);
    }
  })();
  return Object.assign(conn, {
    seen,
    statuses,
    events: () => seen.flatMap((u) => (u.type === "event" ? [u.event] : [])),
    waitFor(match: (u: Update) => boolean, timeout = 2000) {
      const found = seen.find(match);
      if (found) return Promise.resolve(found);
      return new Promise<Update>((resolve, reject) => {
        waiters.push({ match, resolve });
        setTimeout(() => reject(new Error("timed out waiting for an update")), timeout);
      });
    },
  });
}

export const isEvent =
  (type: Event["type"], extra: (e: any) => boolean = () => true) =>
  (u: Update) =>
    u.type === "event" && u.event.type === type && extra(u.event);
