import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { createFile, replaceFile } from "../durable.ts";
import type { PushKinds } from "../protocol.ts";
import { fromHex, toHex } from "../wire/bytes.ts";
import { generateKeyPair, type KeyPair, keyPairFrom } from "../wire/noise.ts";
import { deviceId } from "../wire/pairing.ts";
import { cleanName } from "../wire/text.ts";

/**
 * `approver`: it may approve, reject and revoke others and make tickets. `worker`: it may run tools
 * for worker sessions, stored only when true.
 */
export type StoredDevice = {
  id: string;
  key: string;
  name: string;
  added: number;
  lastSeen?: number;
  approver: boolean;
  worker?: true;
  offered?: true;
  reach?: "own";
  /** The owner's limits apply to it though it reaches every session. */
  limited?: true;
};

export type PushSub = { endpoint: string; p256dh: string; auth: string; added: number };
/** A device's push state, stored with it and never listed to anyone else. */
export type DevicePush = { subs: PushSub[]; kinds?: Partial<PushKinds> };

type Stored = StoredDevice & { push?: DevicePush };

/** Undefined when it is not a push state: it is then dropped, not fatal. */
function readPush(value: unknown): DevicePush | undefined {
  const p = value as DevicePush | undefined;
  if (!p || !Array.isArray(p.subs)) return undefined;
  const subs = p.subs.filter(
    (s) =>
      typeof s?.endpoint === "string" &&
      typeof s.p256dh === "string" &&
      typeof s.auth === "string" &&
      typeof s.added === "number",
  );
  let kinds: Record<string, unknown> | undefined;
  if (p.kinds && typeof p.kinds === "object") {
    kinds = Object.fromEntries(Object.entries(p.kinds).filter(([, v]) => typeof v === "boolean"));
  }
  return { subs, ...(kinds ? { kinds } : {}) };
}

/** A file the remote layer cannot use. The core runs on with the listener off and says why. */
export class StoreProblem extends Error {}

const RESTORE_KEY = "restore it, or move it away to make a new one and pair them again";

/**
 * The core's static key pair, made on first use, mode 0600. Devices pin its public half, so a file
 * that is there but unusable is never replaced: the owner decides.
 */
export function coreKeyPair(data: string): KeyPair {
  const path = join(data, "core-key.json");
  if (!existsSync(path)) {
    const pair = generateKeyPair();
    const text = JSON.stringify({ publicKey: toHex(pair.publicKey), privateKey: toHex(pair.privateKey) });
    createFile(path, `${text}\n`);
    return pair;
  }
  if (process.platform !== "win32" && statSync(path).mode & 0o077)
    throw new StoreProblem(`${path} can be read by others: run chmod 600 ${path}`);
  let stored: unknown;
  try {
    stored = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new StoreProblem(`${path} is not JSON. Paired devices pin this key: ${RESTORE_KEY}`);
  }
  const privateKey = (stored as { privateKey?: unknown })?.privateKey;
  const secret = typeof privateKey === "string" ? fromHex(privateKey) : undefined;
  if (secret?.length !== 32) {
    throw new StoreProblem(`${path} does not hold a key. Paired devices pin it: ${RESTORE_KEY}`);
  }
  return keyPairFrom(secret);
}

function readDevices(path: string): Stored[] {
  if (!existsSync(path)) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    throw new StoreProblem(`${path} is not JSON: fix it or move it away`);
  }
  const list = (parsed as { devices?: unknown })?.devices;
  if (!Array.isArray(list)) throw new StoreProblem(`${path} has no devices list: fix it or move it away`);
  return list.map((d: Record<string, unknown>, i) => {
    const key = typeof d?.key === "string" ? fromHex(d.key) : undefined;
    const ok =
      key?.length === 32 &&
      d.id === deviceId(key) &&
      cleanName(d.name) === d.name &&
      typeof d.added === "number" &&
      (d.lastSeen === undefined || typeof d.lastSeen === "number") &&
      typeof d.approver === "boolean" &&
      (d.worker === undefined || d.worker === true) &&
      (d.offered === undefined || d.offered === true) &&
      (d.reach === undefined || d.reach === "own") &&
      (d.limited === undefined || d.limited === true);
    if (!ok) throw new StoreProblem(`${path}: device ${i + 1} is not valid: fix it or remove it`);
    const push = readPush(d.push);
    return {
      id: d.id,
      key: d.key,
      name: d.name,
      added: d.added,
      ...(d.lastSeen !== undefined ? { lastSeen: d.lastSeen } : {}),
      approver: d.approver,
      ...(d.worker ? { worker: true } : {}),
      ...(d.offered ? { offered: true } : {}),
      ...(d.reach === "own" ? { reach: "own" } : {}),
      ...(d.limited ? { limited: true } : {}),
      ...(push ? { push } : {}),
    } as Stored;
  });
}

function bare({ push: _, ...device }: Stored): StoredDevice {
  return device;
}

export class DeviceStore {
  private readonly path: string;
  private devices: Stored[];

  constructor(data: string) {
    this.path = join(data, "devices.json");
    this.devices = readDevices(this.path);
  }

  list(): StoredDevice[] {
    return this.devices.map(bare);
  }

  byKey(key: Uint8Array): StoredDevice | undefined {
    const hex = toHex(key);
    const d = this.devices.find((d) => d.key === hex);
    return d && bare(d);
  }

  byId(id: string): StoredDevice | undefined {
    const d = this.devices.find((d) => d.id === id);
    return d && bare(d);
  }

  /** A device's push state: empty when it has none, undefined when there is no such device. */
  push(id: string): DevicePush | undefined {
    const d = this.devices.find((d) => d.id === id);
    return d && structuredClone(d.push ?? { subs: [] });
  }

  pushing(): { id: string; push: DevicePush }[] {
    const pushing = this.devices.filter((d) => d.push?.subs.length);
    return pushing.map((d) => ({ id: d.id, push: structuredClone(d.push!) }));
  }

  setPush(id: string, push: DevicePush): boolean {
    const d = this.devices.find((d) => d.id === id);
    if (!d) return false;
    d.push = push;
    this.save();
    return true;
  }

  /** A key already known is left as it is, so no approval can demote or rename a paired device. */
  add(key: Uint8Array, name: string, approver: boolean, worker = false, reach: "all" | "own" = "all"): StoredDevice {
    const hex = toHex(key);
    const known = this.devices.find((d) => d.key === hex);
    if (known) return bare(known);
    const device: StoredDevice = {
      id: deviceId(key),
      key: toHex(key),
      name,
      added: Date.now(),
      approver,
      ...(worker ? { worker: true as const } : {}),
      ...(reach === "own" ? { reach: "own" as const } : {}),
    };
    this.devices.push(device);
    this.save();
    return { ...device };
  }

  update(
    id: string,
    change: {
      name?: string;
      approver?: boolean;
      worker?: boolean;
      offered?: true;
      reach?: "all" | "own";
      limited?: boolean;
      lastSeen?: number;
    },
  ): StoredDevice | undefined {
    const device = this.devices.find((d) => d.id === id);
    if (!device) return undefined;
    const { worker, reach, limited, ...rest } = change;
    if (limited === true) device.limited = true;
    else if (limited === false) delete device.limited;
    Object.assign(device, rest);
    if (reach === "own") {
      device.reach = "own";
    } else if (reach === "all") {
      delete device.reach;
    }
    if (worker === true) {
      device.worker = true;
    } else if (worker === false) {
      delete device.worker;
    }
    this.save();
    return bare(device);
  }

  remove(id: string): boolean {
    const before = this.devices.length;
    this.devices = this.devices.filter((d) => d.id !== id);
    if (this.devices.length === before) return false;
    this.save();
    return true;
  }

  private save() {
    replaceFile(this.path, `${JSON.stringify({ devices: this.devices }, null, 1)}\n`);
  }
}
