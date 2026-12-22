import { toHex } from "./bytes.ts";

/** The device channel's prologue is empty, so a relay handshake can never pass as a device's. */
export const RELAY_PROLOGUE = new TextEncoder().encode("wisp relay control 1");

/** Where a device dials: `/c/<core key in hex>`. */
export const DEVICE_PATH = "/c/";
export const CONTROL_PATH = "/core";
/** A core's data connection for one waiting device: `/core/data/<id>`. */
export const DATA_PATH = "/core/data/";

export const RELAY_CLOSE = {
  notConnected: { code: 4404, reason: "the core is not connected" },
  replaced: { code: 4409, reason: "another connection proved the same key" },
  tooMany: { code: 4429, reason: "too many connections: wait a while" },
  notPickedUp: { code: 4408, reason: "the core did not pick up in time" },
  notAllowed: { code: 4403, reason: "this relay serves other cores only" },
  idle: { code: 4000, reason: "idle too long" },
  tooFast: { code: 4413, reason: "more than the relay can hold for this connection" },
} as const;

/** A device waits under `id`, which the core names on a fresh data connection. `address` is the relay's word only. */
export type DeviceNotice = { type: "device"; id: string; address: string };
export type RelayNotice = DeviceNotice | { type: "ping" };

export const KEEPALIVE_MS = 30_000;
export const SILENCE_MS = 75_000;
/** Time a core gives the relay from opening the control socket to a finished handshake. */
export const CONNECT_MS = 10_000;

/** The relay a core uses when its config names none (kb/relay-default.md). */
export const DEFAULT_RELAY = "wss://wisp.wavedash.eu";
/** `[remote] relay = "off"`: no relay at all. */
export const RELAY_OFF = "off";

export function relayDeviceUrl(relay: string, coreKey: Uint8Array): string {
  return `${relay.replace(/\/+$/, "")}${DEVICE_PATH}${toHex(coreKey)}`;
}

export function relayUrlProblem(text: unknown): string | undefined {
  if (typeof text !== "string") return "remote.relay should be a wss:// address";
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return "remote.relay should be a wss:// address";
  }
  if (url.protocol !== "wss:" && url.protocol !== "ws:") return "remote.relay should start with wss://";
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    return "remote.relay should be only wss:// and a host";
  }
  return undefined;
}
