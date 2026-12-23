import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "../durable.ts";
import type { SessionId } from "../protocol.ts";
import { equalBytes, fromHex, toHex } from "../wire/bytes.ts";

/** A session's link, as kept. The secret is kept whole so the owner can copy the link again. */
type Kept = { id: string; secret: string; session: SessionId; created: number };

const ID = /^[0-9a-f]{16}$/;
const SECRET = /^[0-9a-f]{32}$/;

function read(path: string): Kept[] {
  if (!existsSync(path)) return [];
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { links?: unknown };
    if (!Array.isArray(parsed.links)) return [];
    return parsed.links.filter(
      (l): l is Kept =>
        typeof l?.id === "string" &&
        ID.test(l.id) &&
        typeof l.secret === "string" &&
        SECRET.test(l.secret) &&
        typeof l.session === "string" &&
        typeof l.created === "number",
    );
  } catch {
    return [];
  }
}

/**
 * Links to one session each, in `links.json` in the data folder, and the devices each let in since
 * the core started (kb/session-links.md).
 */
export class Links {
  private readonly path: string;
  private kept: Kept[];
  /** Device id to the sessions a link let it into. */
  private readonly visitors = new Map<string, Set<SessionId>>();

  constructor(data: string) {
    this.path = join(data, "links.json");
    this.kept = read(this.path);
  }

  has(session: SessionId): boolean {
    return this.kept.some((l) => l.session === session);
  }

  /** The session's link, made the first time. */
  linkOf(session: SessionId): { id: Uint8Array; secret: Uint8Array } {
    let link = this.kept.find((l) => l.session === session);
    if (!link) {
      const id = toHex(crypto.getRandomValues(new Uint8Array(8)));
      const secret = toHex(crypto.getRandomValues(new Uint8Array(16)));
      link = { id, secret, session, created: Date.now() };
      this.kept = [...this.kept, link];
      this.write();
    }
    return { id: fromHex(link.id)!, secret: fromHex(link.secret)! };
  }

  /** Turns the session's link off. Returns the devices it had let in, to be closed. */
  remove(session: SessionId): string[] {
    if (!this.has(session)) return [];
    this.kept = this.kept.filter((l) => l.session !== session);
    this.write();
    const out: string[] = [];
    for (const [device, sessions] of this.visitors) {
      if (!sessions.delete(session)) continue;
      out.push(device);
      if (!sessions.size) this.visitors.delete(device);
    }
    return out;
  }

  /** The session a presented link opens, or undefined. The secret is compared in full. */
  check(presented: { id?: unknown; secret?: unknown } | undefined): SessionId | undefined {
    const id = typeof presented?.id === "string" ? presented.id : "";
    const secret = typeof presented?.secret === "string" ? fromHex(presented.secret) : undefined;
    const link = this.kept.find((l) => l.id === id);
    if (!link || !secret || !equalBytes(fromHex(link.secret)!, secret)) return undefined;
    return link.session;
  }

  /** `device` came in through the session's link. */
  grant(device: string, session: SessionId): void {
    this.visitors.set(device, new Set([...(this.visitors.get(device) ?? []), session]));
  }

  /** Whether a link let `device` into `session`, and that link is still on. */
  sees(device: string, session: SessionId): boolean {
    return !!this.visitors.get(device)?.has(session) && this.has(session);
  }

  /** Devices that came in only through links: no stored device of theirs. */
  isVisitor(device: string): boolean {
    return this.visitors.has(device);
  }

  visitorIds(): string[] {
    return [...this.visitors.keys()];
  }

  private write() {
    replaceFile(this.path, `${JSON.stringify({ links: this.kept }, null, 1)}\n`);
  }
}
