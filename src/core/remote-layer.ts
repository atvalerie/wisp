import type { CoreInfo, CoreMessage, Event, Hello, Request } from "../protocol.ts";
import type { CoreConfig } from "./config.ts";
import type { HandlerContext } from "./handler.ts";
import type { Peer, StreamPeer } from "./peer.ts";
import type { PushSession } from "./push.ts";

/** What the remote layer gets from the core: the line handling the Unix socket uses. */
export type CoreInside = {
  data: string;
  note(line: string): void;
  user: string;
  line(peer: StreamPeer, line: string): void;
  gone(peer: StreamPeer, why?: string): void;
  /** Welcomes a greeted peer the layer held, once its device is approved. */
  welcome(peer: Peer): void;
  local(message: CoreMessage): void;
  remote(): CoreConfig["remote"];
  /** What `info()` answers changed by itself, as the relay link coming up or going down. */
  changed(): void;
  /** A device was revoked or unpaired itself. */
  forgotten?(id: string): void;
  /** The session a presented link opens, granted to `device` (kb/session-links.md). */
  linked?(presented: Hello["link"], device: string): string | undefined;
  /** A device a pool's ticket paired joins that pool (kb/pool-invites.md). */
  joined?(pool: string, device: string): void;
  hasPool?(pool: string): boolean;
};

export type RemoteLayer = {
  /** Requests about devices, answered for local peers. */
  devices(peer: Peer, r: Request): ReturnType<NonNullable<HandlerContext["devices"]>>;
  info(): NonNullable<CoreInfo["remote"]>;
  reconfigure(): void;
  /** A greeted channel peer is the layer's to welcome, hold or turn away: true when it took it. */
  holds(peer: Peer, hello: Hello): boolean;
  /** A line from a greeted peer not yet welcomed: true when the layer took it, as code pairing's reveal. */
  // biome-ignore lint/suspicious/noExplicitAny: a parsed line of any shape, checked field by field
  early(peer: Peer, message: any): boolean;
  manages(peer: Peer): boolean;
  mayWork(peer: Peer): boolean;
  /** The paired devices the owner's limits apply to: every one of `own` reach, and those switched to it. */
  limited(): { id: string; reach: "all" | "own" }[];
  /** A paired device's name, by id. */
  deviceName(id: string): string | undefined;
  /** A session link's text, or undefined while remote access is off (kb/session-links.md). */
  linkText(id: Uint8Array, secret: Uint8Array): string | undefined;
  /** What `peer` may touch (reach.ts). `all` for a local peer. */
  reachOf(peer: Peer): "all" | "own";
  /** True the first time this device offers a worker since it was paired, false after. */
  firstOffer(peer: Peer): boolean;
  sessionEvent(session: PushSession, event: Event): void;
  /** An account of a session's agent reached its limit during a turn. */
  limit(session: PushSession): void;
  /** Logs the refusal of a stranger, within the per-address limit. */
  refused(peer: Peer, line: string): void;
  stop(): Promise<void>;
};
