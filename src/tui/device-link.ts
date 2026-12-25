import type { Connection } from "../client/connection.ts";
import { devicesArrived, remoteKnown } from "./devices.ts";
import { notice, type State } from "./state.ts";
import type { DeviceRequest } from "./types.ts";

/**
 * Runs a request of the devices screen. A list refused as forbidden leaves that part out. Changes
 * are confirmed by the `devices` push that follows, and a refusal is a notice.
 */
export async function deviceRequest(state: State, c: Connection, request: DeviceRequest) {
  try {
    if (request.type === "list_devices") remoteKnown(state, await c.request({ type: "core_info" }));
    if (request.type === "list_devices" && state.local) {
      state.notes = await c.request({ type: "list_notes" }).catch(() => state.notes);
      state.guestAccounts = await c.request({ type: "list_guest_accounts" }).catch(() => state.guestAccounts);
      state.guestLimits = await c.request({ type: "list_guest_limits" }).catch(() => state.guestLimits);
      state.pools = await c
        .request({ type: "list_pools" })
        .then((r) => r.pools)
        .catch(() => state.pools);
    }
    const result = (await c.request(request)) as {
      type: string;
      devices?: never;
      pending?: never;
      ticket?: string;
      expiresAt?: number;
    };
    if (result.type === "devices") devicesArrived(state, result.devices!, result.pending!);
    if (result.type === "ticket" && state.devicesView) {
      const worker = request.type === "create_ticket" && request.worker === true;
      const reach = worker ? (request.reach === "all" ? "all" : "own") : undefined;
      const pool = request.type === "create_ticket" ? request.pool : undefined;
      state.devicesView.ticket = {
        text: result.ticket!,
        expiresAt: result.expiresAt!,
        ...(worker ? { worker, reach } : {}),
        ...(pool ? { pool } : {}),
      };
      if (worker) state.toCopy = result.ticket!;
      state.devicesView.top = 0;
    }
  } catch (error) {
    const { code, message } = error as { code?: string; message: string };
    const view = state.devicesView;
    if (code === "unsupported" && view) view.off = true;
    else if (request.type === "list_devices" && view && code === "forbidden") view.unmanaged = true;
    else if (request.type === "list_devices" && view) view.error = `could not list the devices: ${message}`;
    else notice(state, message, "warn", 8000);
  }
}
