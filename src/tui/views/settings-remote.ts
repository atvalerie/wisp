import type { State } from "../state.ts";
import type { SettingRow } from "./settings.ts";
import { LABEL } from "./settings.ts";

/** What each `guestModes` lets a guest prompt in (kb/guest-modes.md). */
const GUEST_MODES = { ask: "Ask, Plan, Strict", auto: "also Auto, Accept edits", any: "any mode" } as const;

/** Said on whatever a client elsewhere cannot do, since it touches the core's machine. */
export const AT_MACHINE = "changed only where the agents run";

/** The core's listener for devices elsewhere. A client elsewhere only shows its switches. */
export function remoteRows(state: State): SettingRow[] {
  const remote = state.settingsView?.info?.remote;
  if (!remote) return [];
  const local = state.local;
  const line = (name: string, text: string, fg = "text") => [
    { text: `  ${name.padEnd(LABEL - 2)}`, style: { fg: "textDim" } },
    { text, style: { fg } },
  ];
  const rows: SettingRow[] = [{ line: [] }, { line: [{ text: "Remote", style: { fg: "accent2", bold: true } }] }];
  const on = remote.listen !== undefined;
  let access = "off";
  if (remote.listening) access = `on, listening on ${remote.address ?? remote.listen}`;
  else if (on) access = `on, but not listening on ${remote.listen}`;
  const listen = {
    act: { kind: "listen", on } as const,
    hint: on ? "enter - turn off" : "enter - set the listen address",
  };
  rows.push({
    id: "remote.access",
    ...(local ? listen : { hint: AT_MACHINE }),
    line: line("remote access", access, remote.listening ? "success" : "textDim"),
  });
  rows.push({ line: line("", "a paired device runs commands here", "warn") });
  const input = state.settingsView?.input?.id === "remote.listen" ? state.settingsView.input : undefined;
  if (input) {
    rows.push({
      id: "remote.listen",
      act: { kind: "listen", on: false },
      field: { editor: input.editor },
      hint: "enter - listen   escape - drop",
      line: line("listen", ""),
    });
  }
  const relay = remote.relay;
  let relayText = "off";
  let relayFg = "textDim";
  if (relay?.connected) {
    relayText = `${relay.url}, connected`;
    relayFg = "success";
  } else if (relay) {
    relayText = `${relay.url}, not connected${relay.problem ? `: ${relay.problem}` : ""}`;
    relayFg = "warn";
  }
  const setRelay = { act: { kind: "relay" } as const, hint: "enter - change   empty - the default   off - none" };
  rows.push({
    id: "remote.relay",
    ...(local ? setRelay : { hint: AT_MACHINE }),
    copy: relay?.url,
    line: line("relay", relayText, relayFg),
  });
  const relayInput = state.settingsView?.input?.id === "remote.relayUrl" ? state.settingsView.input : undefined;
  if (relayInput) {
    rows.push({
      id: "remote.relayUrl",
      act: { kind: "relay" },
      field: { editor: relayInput.editor },
      hint: "enter - keep   escape - drop",
      line: line("relay", ""),
    });
  }
  if (remote.problem) rows.push({ id: "remote.problem", copy: remote.problem, line: line("", remote.problem, "warn") });
  if (remote.key) {
    rows.push({
      id: "remote.key",
      about: true,
      act: { kind: "copy", text: remote.key },
      copy: remote.key,
      line: line("core key", remote.key, "textDim"),
    });
  }
  const email = remote.showEmail ? "on" : "off";
  if (local) {
    rows.push({
      id: "remote.showEmail",
      act: { kind: "set", table: "remote", key: "showEmail", values: [false, true], now: remote.showEmail },
      copy: email,
      hint: "enter - change",
      line: line("showEmail", email),
    });
  } else {
    rows.push({ id: "remote.showEmail", copy: email, hint: AT_MACHINE, line: line("showEmail", email) });
  }
  const modes = remote.guestModes ?? "ask";
  const said = GUEST_MODES[modes];
  if (local) {
    rows.push({
      id: "remote.guestModes",
      act: { kind: "set", table: "remote", key: "guestModes", values: ["ask", "auto", "any"], now: modes },
      copy: said,
      hint: "enter - change",
      line: line("guests prompt in", said),
    });
  } else {
    rows.push({ id: "remote.guestModes", copy: said, hint: AT_MACHINE, line: line("guests prompt in", said) });
  }
  rows.push({
    id: "remote.devices",
    act: { kind: "devices" },
    hint: "enter - open",
    line: line("devices", "/devices"),
  });
  return rows;
}

/** Where remote access listens when it is first turned on: every interface, on wisp's port. */
export const LISTEN_DEFAULT = "0.0.0.0:7420";
