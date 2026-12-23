import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import { replaceFile } from "../durable.ts";
import type { SessionId, Share } from "../protocol.ts";
import { inside } from "./folders.ts";
import { WispError } from "./session.ts";

/** A session, or a folder of the core's machine, shared with one guest. */
type Kept = { device: string; session: SessionId } | { device: string; folder: string };

const DEVICE = /^[0-9a-f]{24}$/;
/** The most shares a core keeps, over every guest. */
export const SHARES_MAX = 256;

function read(path: string): Kept[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { shares?: unknown };
    if (!Array.isArray(parsed.shares)) return [];
    return parsed.shares.filter(
      (s): s is Kept =>
        typeof s?.device === "string" &&
        DEVICE.test(s.device) &&
        (typeof s.session === "string" || typeof s.folder === "string"),
    );
  } catch {
    return [];
  }
}

/** The real folder of `path`, or undefined when it is none. */
export function realFolder(path: unknown): string | undefined {
  if (typeof path !== "string" || !isAbsolute(path)) return undefined;
  try {
    const real = realpathSync(path);
    return statSync(real).isDirectory() ? real : undefined;
  } catch {
    return undefined;
  }
}

/**
 * What is shared with one person rather than a pool, in `shares.json` in the data folder: sessions,
 * and folders whose sessions they all see and where they start their own (kb/shares.md).
 */
export class Shares {
  private readonly path: string;
  private kept: Kept[];

  constructor(data: string) {
    this.path = join(data, "shares.json");
    this.kept = read(this.path);
  }

  list(): Share[] {
    return this.kept.map((s) => ({ ...s }));
  }

  /** The devices `session` is shared with. */
  withSession(session: SessionId): string[] {
    return this.kept.flatMap((s) => ("session" in s && s.session === session ? [s.device] : []));
  }

  /** The devices the real folder `folder` is shared with. */
  withFolder(folder: string): string[] {
    return this.kept.flatMap((s) => ("folder" in s && s.folder === folder ? [s.device] : []));
  }

  /** The folders shared with `device`. */
  folders(device: string): string[] {
    return this.kept.flatMap((s) => ("folder" in s && s.device === device ? [s.folder] : []));
  }

  hasSession(device: string, session: unknown): boolean {
    return this.kept.some((s) => "session" in s && s.device === device && s.session === session);
  }

  /** Whether `cwd`, a real path, is in a folder shared with `device`. */
  covers(device: string, cwd: unknown): boolean {
    return (
      typeof cwd === "string" && this.kept.some((s) => "folder" in s && s.device === device && inside(s.folder, cwd))
    );
  }

  /** Shares a session or a real folder with `device`, or stops. Throws `bad_request`. */
  set(device: unknown, what: { session: SessionId } | { folder: string }, on: boolean): void {
    if (typeof device !== "string" || !DEVICE.test(device))
      throw new WispError("bad_request", "device must be a device id");
    const same = (s: Kept) =>
      s.device === device &&
      ("session" in what ? "session" in s && s.session === what.session : "folder" in s && s.folder === what.folder);
    const rest = this.kept.filter((s) => !same(s));
    if (on && rest.length >= SHARES_MAX)
      throw new WispError("bad_request", `a core keeps at most ${SHARES_MAX} shares`);
    this.kept = on ? [...rest, { device, ...what } as Kept] : rest;
    this.write();
  }

  /** A device gone: what was shared with it goes. */
  forget(device: string): boolean {
    if (!this.kept.some((s) => s.device === device)) return false;
    this.kept = this.kept.filter((s) => s.device !== device);
    this.write();
    return true;
  }

  /** A session deleted: its shares go. */
  dropSession(session: SessionId): void {
    if (!this.withSession(session).length) return;
    this.kept = this.kept.filter((s) => !("session" in s && s.session === session));
    this.write();
  }

  private write() {
    replaceFile(this.path, `${JSON.stringify({ shares: this.kept }, null, 1)}\n`);
  }
}
