import { networkInterfaces } from "node:os";
import type { Server, ServerWebSocket } from "bun";
import { type CoreInfo, type Hello, MAX_LINE, type Request, type Result } from "../protocol.ts";
import { toHex } from "../wire/bytes.ts";
import { Gate } from "../wire/gate.ts";
import { type KeyPair, MAX_MESSAGE } from "../wire/noise.ts";
import { encodeLink } from "../wire/pairing.ts";
import { relayDeviceUrl, SILENCE_MS } from "../wire/relay.ts";
import { printable, Refusals } from "../wire/text.ts";
import { type Channel, channels, type FrameSocket } from "./channel.ts";
import { hostPort } from "./config.ts";
import { deviceRequest, isDeviceRequest } from "./device-admin.ts";
import { coreKeyPair, DeviceStore, StoreProblem } from "./devices.ts";
import { Introductions, type IntroLimits } from "./introduce.ts";
import { type ChannelPeer, PAIRING_LIMITS, Pairing, type PairingLimits } from "./pairing.ts";
import { type Peer, STALL_MS, type StreamPeer } from "./peer.ts";
import { type PushTiming, pushService } from "./push.ts";
import { type Backoff, relayLink } from "./relay-link.ts";
import type { CoreInside, RemoteLayer } from "./server.ts";
import { WispError } from "./session.ts";

/** Limits on what anyone on the network can make the core do before it knows them. */
export type RemoteLimits = PairingLimits & {
  /** Time from opening to a settled hello: welcomed, waiting with its code shown, or refused. */
  handshakeMs: number;
  handshakes: number;
  /** New connections per minute, from one address and in all. A relayed device is `relay:<its address>`. */
  perAddress: number;
  perMinute: number;
  /** How long a device may take none of what is queued for it. */
  stallMs: number;
  /** How long a remote channel may send nothing, pings included, before it is cut. */
  silenceMs: number;
  /** Reconnecting to the relay, and for tests its keepalive timing. */
  relayBackoff?: Backoff;
  relayTiming?: { keepaliveMs: number; silenceMs: number; connectMs: number };
  /** How long and how many introductions wait for their device. Tests only. */
  introductions?: IntroLimits;
  /** Tests only: push coalescing and deadlines, and host:port of a fake push service allowed over http. */
  pushTiming?: Partial<PushTiming>;
  pushTestHosts?: string[];
};

export const LIMITS: RemoteLimits = {
  ...PAIRING_LIMITS,
  handshakeMs: 10_000,
  handshakes: 16,
  perAddress: 20,
  perMinute: 120,
  stallMs: STALL_MS,
  silenceMs: SILENCE_MS,
};

type Socket = { address: string; channel?: Channel };

/**
 * The encrypted listener and the relay link, each off until `[remote] listen` or `relay` names an
 * address. A bad key or device file leaves both off with a `problem` and the core running.
 */
export function remoteLayer(limits: Partial<RemoteLimits> = {}): (core: CoreInside) => RemoteLayer {
  const l = { ...LIMITS, ...limits };
  return (core) => {
    const live = new Set<ChannelPeer & StreamPeer>();
    let state: { key: KeyPair; pairing: Pairing } | undefined;
    let server: Server<Socket> | undefined;
    let link: ReturnType<typeof relayLink> | undefined;
    let problem: string | undefined;
    // Per network (an IPv6 /64 is one source), with relayed devices under `relay:<address>`.
    const gate = new Gate({ perAddressPerMinute: l.perAddress, perMinute: l.perMinute });
    const refusals = new Refusals(core.note);
    const refused = (address: string, line: string) => refusals.log(address, line);
    const chans = channels({ core, key: () => state!.key, pairing: () => state!.pairing, live, refused, limits: l });
    const intros = new Introductions(
      () => state?.pairing,
      () => live,
      core.note,
      l.introductions,
    );
    const push = pushService({
      data: core.data,
      store: () => state?.pairing.store,
      coreKey: () => state?.key.publicKey,
      config: core.remote,
      note: core.note,
      attached: (device, session) =>
        [...live].some((p) => !p.dead && p.device?.id === device && p.attached.has(session)),
      ...(l.pushTiming ? { timing: l.pushTiming } : {}),
      ...(l.pushTestHosts ? { testHosts: l.pushTestHosts } : {}),
    });

    function load(): typeof state {
      if (state) return state;
      try {
        const key = coreKeyPair(core.data);
        const store = new DeviceStore(core.data);
        const around = {
          user: core.user,
          coreKey: key.publicKey,
          note: core.note,
          refused,
          addresses,
          live: () => live,
          local: core.local,
          welcome: (peer: Peer) => {
            core.welcome(peer);
            intros.welcomed(peer);
          },
          linked: (presented: Hello["link"], device: string) => core.linked?.(presented, device),
          joined: (pool: string, device: string) => core.joined?.(pool, device),
          hasPool: (pool: string) => core.hasPool?.(pool) === true,
          forgotten: (id: string) => {
            intros.forget(id);
            core.forgotten?.(id);
          },
        };
        state = { key, pairing: new Pairing(store, around, l) };
      } catch (error) {
        if (!(error instanceof StoreProblem)) throw error;
        problem = error.message;
        core.note(`remote: ${problem}. The listener and the relay stay off`);
      }
      return state;
    }

    /**
     * Where a ticket says to dial: the direct addresses, then the relay's. A guest is on another
     * network, so with the relay up theirs has it first and no private address (kb/ticket-addresses.md).
     */
    function addresses(guest: boolean): string[] {
      const relay = core.remote().relay;
      if (!link || !relay || !state) return direct();
      const relayed = relayDeviceUrl(relay, state.key.publicKey);
      if (guest && link.connected()) return [relayed, ...direct().filter((a) => !isPrivate(new URL(a).hostname))];
      return [...direct(), relayed];
    }

    /** The listener's ws:// addresses as a device dials them: each interface's for a wildcard bind. */
    function direct(): string[] {
      const out: string[] = [];
      if (server) {
        const host = hostPort(core.remote().listen ?? "")?.host ?? "127.0.0.1";
        const wild = host === "0.0.0.0" || host === "::";
        const hosts = wild ? interfaceHosts(host === "::") : [host];
        if (!hosts.length) hosts.push(host === "::" ? "::1" : "127.0.0.1");
        out.push(...hosts.map((h) => `ws://${h.includes(":") ? `[${h}]` : h}:${server!.port}/`));
      }
      return out;
    }

    function admit(address: string): boolean {
      return gate.admit(address);
    }

    let started: { listen?: string; relay?: string } = {};
    function start() {
      problem = undefined;
      const { listen, relay } = core.remote();
      started = { listen, relay };
      if (!listen && !relay) return;
      if (!load()) return;
      if (relay) startRelay(relay);
      if (listen) listenOn(listen);
    }

    function startRelay(url: string) {
      link = relayLink({
        url,
        key: state!.key,
        note: core.note,
        changed: core.changed,
        backoff: l.relayBackoff,
        ...(l.relayTiming ? { timing: l.relayTiming } : {}),
        open(sock, address) {
          if (admit(address)) return chans.open(sock, address);
          refused(address, `remote: refused a connection from ${printable(address)}: too many`);
          sock.close(4429, "too many connections, wait a minute");
          return undefined;
        },
      });
    }

    function listenOn(listen: string) {
      const where = hostPort(listen);
      if (!where) {
        problem = `remote.listen ${listen} is not host:port`;
        return;
      }
      try {
        server = Bun.serve<Socket>({
          hostname: where.host,
          port: where.port,
          fetch(request, srv) {
            const address = srv.requestIP(request)?.address ?? "unknown";
            if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
              return new Response("wisp speaks only WebSocket here\n", { status: 426 });
            }
            if (!admit(address)) {
              refused(address, `remote: refused a connection from ${printable(address)}: too many`);
              return new Response("too many connections, wait a minute\n", { status: 429 });
            }
            if (srv.upgrade(request, { data: { address } })) return undefined;
            return new Response("upgrade failed\n", { status: 400 });
          },
          websocket: {
            maxPayloadLength: MAX_MESSAGE,
            // Far above one window and one line: Bun drops a frame (send returns 0) only past it.
            backpressureLimit: 4 * MAX_LINE,
            // No idle cut by Bun: the channel cuts a device silent for `silenceMs`, pings included.
            idleTimeout: 0,
            open(ws: ServerWebSocket<Socket>) {
              const sock: FrameSocket = {
                send: (frame) => ws.send(frame) !== 0,
                buffered: () => ws.getBufferedAmount(),
                close: (code, reason) => ws.close(code, reason),
                terminate: () => ws.terminate(),
              };
              ws.data.channel = chans.open(sock, ws.data.address);
            },
            message: (ws, message) =>
              ws.data.channel?.frame(typeof message === "string" ? message : new Uint8Array(message)),
            drain: (ws) => ws.data.channel?.drain(),
            close: (ws) => ws.data.channel?.closed(),
          },
        });
        core.note(`remote: listening on ${where.host}:${server.port}`);
      } catch (error) {
        server = undefined;
        problem = `cannot listen on ${listen}: ${(error as Error).message}`;
        core.note(`remote: ${problem}`);
      }
    }

    function stopAll() {
      server?.stop(true);
      server = undefined;
      link?.stop();
      link = undefined;
      for (const peer of live) peer.drop("the remote listener stopped");
    }

    start();
    return {
      devices(peer: Peer, r: Request): Result | Promise<Result> | undefined {
        if (r.type.startsWith("push_")) {
          // Push is a device's own business: the core's machine has its own notifications.
          const device = peer.local ? undefined : peer.device?.id;
          if (!device) throw new WispError("forbidden", "push is for a paired device, about itself");
          if (r.type === "push_info") return push.info(device);
          if (r.type === "push_subscribe") return push.subscribe(device, r.subscription);
          if (r.type === "push_unsubscribe") return push.unsubscribe(device, r.endpoint);
          if (r.type === "push_kinds") return push.setKinds(device, r.kinds);
          if (r.type === "push_test") return push.test(device);
        }
        if (r.type === "introduce" && state) return intros.introduce(peer, r.device, r.cores);
        if (!state) {
          if (r.type === "list_devices" && (peer.local || peer.device)) {
            return { type: "devices", devices: [], pending: [] };
          }
          if (isDeviceRequest(r)) {
            const why = problem ?? "remote access has not run yet: [remote] relay is off and listen is not set";
            throw new WispError("unsupported", why);
          }
          return undefined;
        }
        return deviceRequest(state.pairing, peer, r);
      },
      holds(peer, hello) {
        if (peer.local) return false;
        state!.pairing.hello(peer as ChannelPeer, hello);
        return true;
      },
      refused: (peer, line) => refused((peer as Partial<ChannelPeer>).address ?? "unknown", line),
      early(peer, message) {
        const owed = state?.pairing.revealing(peer) === true;
        // A reveal no longer owed, as for a device approved by its key meanwhile, is let pass quietly.
        if (message?.type === "pair_reveal") {
          if (owed) state!.pairing.reveal(peer as ChannelPeer, message.nonce);
          return true;
        }
        if (owed) peer.drop("sent a request before revealing its pairing nonce");
        return owed;
      },
      info(): NonNullable<CoreInfo["remote"]> {
        const { listen, relay } = core.remote();
        const relayProblem = link?.problem();
        const relayInfo = relay && {
          url: relay,
          connected: link?.connected() === true,
          ...(relayProblem ? { problem: relayProblem } : {}),
        };
        return {
          ...(listen ? { listen } : {}),
          listening: server !== undefined,
          ...(server ? { address: `${server.hostname}:${server.port}`, addresses: direct().slice(0, 4) } : {}),
          ...(state ? { key: toHex(state.key.publicKey) } : {}),
          ...(problem ? { problem } : {}),
          showEmail: core.remote().showEmail === true,
          guestModes: core.remote().guestModes ?? "ask",
          ...(relayInfo ? { relay: relayInfo } : {}),
        };
      },
      reconfigure() {
        const { listen, relay } = core.remote();
        if (listen === started.listen && relay === started.relay) return;
        stopAll();
        start();
      },
      manages: (peer) => state?.pairing.mayApprove(peer) ?? peer.local,
      mayWork: (peer) => state?.pairing.mayWork(peer) ?? false,
      // Without the device store at hand, a device is held to the least.
      reachOf: (peer) => (peer.local ? "all" : (state?.pairing.reachOf(peer) ?? "own")),
      firstOffer: (peer) => state?.pairing.firstOffer(peer) ?? false,
      limited: () =>
        state?.pairing.store
          .list()
          .flatMap((d) => (d.reach === "own" || d.limited ? [{ id: d.id, reach: d.reach ?? ("all" as const) }] : [])) ??
        [],
      deviceName: (id) => state?.pairing.store.byId(id)?.name,
      linkText(id, secret) {
        const s = load();
        if (!s || !core.remote().listen) return undefined;
        return encodeLink({ id, secret, coreKey: s.key.publicKey, addresses: addresses(true) });
      },
      sessionEvent: push.event,
      limit: push.limit,
      async stop() {
        push.stop();
        intros.stop();
        state?.pairing.stop();
        stopAll();
      },
    };
  };
}

/** Each interface's address, IPv4 only unless `v6`. */
/** Whether an IP address, as a URL writes it, means something only on its own network or machine. */
export function isPrivate(host: string): boolean {
  if (host.startsWith("[")) return /^\[(::1?\]|f[cd]|fe[89ab])/i.test(host);
  return /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host);
}

function interfaceHosts(v6: boolean): string[] {
  // Link-local IPv6 needs a zone, which a URL cannot carry well: those are left out.
  const usable = (i: { internal: boolean; family: string; address: string }) =>
    !i.internal && (v6 || i.family === "IPv4") && !/^fe[89ab]/i.test(i.address);
  return Object.values(networkInterfaces()).flatMap((list) => (list ?? []).filter(usable).map((i) => i.address));
}
