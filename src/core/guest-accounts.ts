import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { replaceFile } from "../durable.ts";
import { WispError } from "./session.ts";

/** The most profiles one list names. */
export const LIST_MAX = 16;

type Kept = { general?: string[]; devices: Record<string, string[]> };

const names = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((v) => typeof v === "string") ? (value as string[]) : undefined;

function read(path: string): Kept {
  if (!existsSync(path)) return { devices: {} };
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as { general?: unknown; devices?: unknown };
    const devices: Record<string, string[]> = {};
    if (parsed.devices && typeof parsed.devices === "object") {
      for (const [id, list] of Object.entries(parsed.devices)) {
        const kept = names(list);
        if (kept?.length) devices[id] = kept;
      }
    }
    const general = names(parsed.general);
    return { ...(general?.length ? { general } : {}), devices };
  } catch {
    return { devices: {} };
  }
}

/**
 * Which profiles each guest's sessions run on, in order, in `guest-accounts.json` in the data
 * folder. The first is where a new session starts, the rest are fallbacks at a limit.
 */
export class GuestAccounts {
  private readonly path: string;
  private kept: Kept;

  constructor(data: string) {
    this.path = join(data, "guest-accounts.json");
    this.kept = read(this.path);
  }

  list(): Kept {
    return structuredClone(this.kept);
  }

  /** A guest device's own list, without the general one. */
  ownList(id: string): string[] | undefined {
    const list = this.kept.devices[id];
    return list && [...list];
  }

  get general(): string[] | undefined {
    return this.kept.general && [...this.kept.general];
  }

  /** A guest device's list: its own, else the general one. */
  forDevice(id: string): string[] | undefined {
    const list = this.kept.devices[id] ?? this.kept.general;
    return list && [...list];
  }

  /** `known`: the profiles the config names now. An empty list removes it. */
  set(device: string | undefined, raw: unknown, known: string[]): void {
    const list = names(raw);
    if (!list) throw new WispError("bad_request", "profiles must list profile names");
    if (device !== undefined && (typeof device !== "string" || !/^[0-9a-f]{24}$/.test(device))) {
      throw new WispError("bad_request", "device must be a device id");
    }
    if (list.length > LIST_MAX) throw new WispError("bad_request", `a list names at most ${LIST_MAX} profiles`);
    if (new Set(list).size !== list.length) throw new WispError("bad_request", "a profile is named twice");
    const unknown = list.find((p) => !known.includes(p));
    if (unknown !== undefined) throw new WispError("bad_request", `no profile ${unknown.slice(0, 40)}`);
    if (device === undefined) {
      if (list.length) this.kept.general = list;
      else delete this.kept.general;
    } else if (list.length) {
      this.kept.devices[device] = list;
    } else {
      delete this.kept.devices[device];
    }
    replaceFile(this.path, `${JSON.stringify(this.kept, null, 1)}\n`);
  }
}
