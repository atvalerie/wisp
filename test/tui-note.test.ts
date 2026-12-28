import { expect, test } from "bun:test";
import type { Device } from "../src/protocol.ts";
import { devicesArrived } from "../src/tui/devices.ts";
import { noteArrived } from "../src/tui/note.ts";
import type { State } from "../src/tui/state.ts";
import { opened, session, shot, testState } from "./support/tui.ts";
import { fakeBackend, press, send, typeText } from "./support/tui-pickers.ts";

const NOTE = { text: "Work only in the app folder.\nAsk before installing anything.\nThanks!", version: "v1" };

const panelOf = (state: State) => state.panel;

function guest(): State {
  const state = testState(90, 16);
  state.local = false;
  state.owner = false;
  state.reach = "own";
  state.core = "paws";
  state.device = { id: "me1", name: "anns-pc" };
  return state;
}

const pane = (state: State) =>
  shot(state)
    .text.split("\n")
    .map((l) => l.slice(l.indexOf("│") + 1).trimEnd());

test("a guest's note is wrapped at the top of a new session, its line breaks kept, with no hint when it fits", async () => {
  const state = guest();
  const { backend } = fakeBackend(state);
  noteArrived(state, NOTE);
  expect(state.notice).toBeUndefined();
  expect(shot(state).text).toMatchSnapshot();
  expect(pane(state).slice(0, 4)).toEqual([
    "  note from paws   Work only in the app folder.",
    "                   Ask before installing anything.",
    "                   Thanks!",
    "",
  ]);
  expect(shot(state).text).not.toContain("/note - read");
  expect(shot(state).text).toContain("No session open.");
  await typeText(state, backend, "n");
  expect(state.editor.text).toBe("n");
  expect(state.panel).toBeUndefined();
});

test("one long line wraps under its head, and a note too long for the pane ends in an ellipsis and /note - read", () => {
  const state = guest();
  noteArrived(state, { text: "word ".repeat(60).trim(), version: "v1" });
  const lines = pane(state);
  expect(lines[0]).toStartWith("  note from paws   word word");
  expect(lines[1]).toStartWith("                   word word");
  expect(lines.slice(0, 6).every((l) => l.length <= 62)).toBe(true);
  expect(lines[5]).toEndWith("…   /note - read");
  expect(lines[6]).toBe("");
  expect(shot(state).text).toContain("No session open.");
  expect(shot(state).text).toMatchSnapshot();
  const short = guest();
  short.size = { width: 90, height: 9 };
  noteArrived(short, { text: "word ".repeat(60).trim(), version: "v1" });
  const top = pane(short);
  const hinted = top.findIndex((l) => l.endsWith("…   /note - read"));
  expect(hinted).toBeGreaterThanOrEqual(0);
  expect(hinted).toBeLessThan(5);
  expect(top[hinted + 1]).toBe("");
  expect(short.size.height).toBe(9);
  expect(shot(short).text).toContain("No session open.");
  const url = guest();
  noteArrived(url, { text: `see https://example.org/${"a".repeat(120)}`, version: "v1" });
  const broken = pane(url);
  expect(broken[1]).toStartWith("                   https://example.org/aaa");
  expect(broken.slice(0, 4).every((l) => l.length <= 62)).toBe(true);
});

test("/note reads the whole note, wrapped to the width now, a long word broken, and keeps wrapping after a resize", async () => {
  const state = guest();
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/no");
  expect(state.panel?.rows?.map((r) => r.label)).not.toContain("/note");
  state.panel = undefined;
  state.editor = { text: "", cursor: 0 };
  noteArrived(state, { text: `First.\nhttps://example.org/${"b".repeat(100)}`, version: "v3" });
  await typeText(state, backend, "/note");
  expect(panelOf(state)?.rows?.map((r) => r.label)).toContain("/note");
  await send(state, backend, press("enter"));
  expect(panelOf(state)?.kind).toBe("note");
  const panelPart = () => shot(state).text.split("├").at(-1)!;
  expect(panelPart()).toContain("https://example.org/bbb");
  expect(panelPart()).not.toContain("…");
  expect(shot(state).text).toMatchSnapshot();
  state.size = { width: 70, height: 16 };
  expect(panelPart()).not.toContain("…");
  expect(
    shot(state)
      .text.split("\n")
      .every((l) => Bun.stringWidth(l) <= 70),
  ).toBe(true);
  expect(shot(state).text).toContain("bbbb");
});

test("over an open session the note is one notice, with /note - read when it has more lines or does not fit", async () => {
  const state = guest();
  opened(state, session("s1", "C:\\proj", "tidy", 1));
  noteArrived(state, { text: "Back at six.\nThe key is under the mat.", version: "v2" });
  expect(state.notice).toMatchObject({ text: "note from paws   Back at six.", detail: "/note - read" });
  noteArrived(state, { text: "One line.", version: "v3" });
  expect(state.notice).toMatchObject({ text: "note from paws   One line." });
  expect(state.notice?.detail).toBeUndefined();
  noteArrived(state, { text: "long ".repeat(30).trim(), version: "v4" });
  expect(state.notice?.detail).toBe("/note - read");
  noteArrived(state, NOTE);
  const { backend } = fakeBackend(state);
  state.notice = undefined;
  await typeText(state, backend, "n");
  expect(state.editor.text).toBe("n");
});

test("at the computer that runs the agents /note opens its row on /devices, and enter writes it in the prompt box", async () => {
  const state = testState(90, 16);
  state.notes = { type: "notes", general: "Old", devices: {} };
  state.editor = { text: "a draft", cursor: 7 };
  const { backend } = fakeBackend(state);
  state.editor = { text: "/note", cursor: 5 };
  expect(await send(state, backend, press("enter"))).toEqual([{ kind: "device", request: { type: "list_devices" } }]);
  devicesArrived(state, [], []);
  expect(state.devicesView?.selected).toBe("guestNote");
  await send(state, backend, press("enter"));
  expect(state.editor.text).toBe("Old");
  await typeText(state, backend, " news");
  await send(state, backend, press("enter"));
  await typeText(state, backend, "/x @y");
  expect(state.panel).toBeUndefined();
  expect(shot(state).text).toMatchSnapshot();
  expect(await send(state, backend, press("s", { ctrl: true }))).toEqual([
    { kind: "note", text: "Old news\n/x @y" },
    { kind: "device", request: { type: "list_devices" } },
  ]);
  expect(state.noteEdit).toBeUndefined();
  expect(state.devicesView?.selected).toBe("guestNote");
  devicesArrived(state, [], []);
  await send(state, backend, press("enter"));
  expect(state.noteEdit).toBeDefined();
  await send(state, backend, press("backspace"));
  await send(state, backend, press("escape"));
  expect(state.noteEdit).toBeUndefined();
  expect(state.devicesView).toBeDefined();
  expect(state.editor.text).toBe("");
});

test("on the devices screen a guest's row marks its note, and n writes it", async () => {
  const state = testState(110, 20);
  const { backend } = fakeBackend(state);
  const now = state.now;
  const devices: Device[] = [
    { id: "aaa", key: "11".repeat(32), name: "ann", added: now, approver: false, reach: "own", connected: true },
    { id: "bbb", key: "22".repeat(32), name: "laptop", added: now, approver: true, connected: false },
  ];
  state.devicesView = { top: 0 };
  state.notes = { type: "notes", devices: { aaa: "Ann only" } };
  devicesArrived(state, devices, []);
  state.devicesView!.selected = "device.aaa";
  const s = shot(state).text;
  expect(s).toContain("ann               connected   guest   note\n");
  expect(s.split("\n").at(-1)).toContain("n - note");
  state.devicesView!.selected = "device.bbb";
  expect(shot(state).text.split("\n").at(-1)).not.toContain("n - note");
  expect(await send(state, backend, press("n", { text: "n" }))).toEqual([]);
  expect(state.noteEdit).toBeUndefined();
  state.devicesView!.selected = "device.aaa";
  await send(state, backend, press("n", { text: "n" }));
  expect(state.noteEdit).toMatchObject({ device: "aaa", name: "ann" });
  expect(state.editor.text).toBe("Ann only");
  expect(shot(state).text).toContain("Note for ann   ctrl+s - save   escape - cancel");
  const effects = await send(state, backend, press("s", { ctrl: true }));
  expect(effects).toContainEqual({ kind: "note", device: "aaa", text: "Ann only" });
  expect(state.devicesView).toBeDefined();
});

test("on the devices screen p picks a guest's accounts in order, and the row and the guests' row show them", async () => {
  const state = testState(110, 22);
  const { backend } = fakeBackend(state);
  const now = state.now;
  state.profiles = [
    { id: "default", available: true },
    { id: "work", label: "Work", available: true },
    { id: "old", available: false },
  ];
  const devices: Device[] = [
    { id: "aaa", key: "11".repeat(32), name: "ann", added: now, approver: false, reach: "own", connected: true },
  ];
  state.devicesView = { top: 0 };
  state.guestAccounts = { type: "guest_accounts", general: ["work"], devices: { aaa: ["old", "default"] } };
  devicesArrived(state, devices, []);
  state.devicesView!.selected = "device.aaa";
  let s = shot(state).text;
  expect(s).toContain("ann               connected   guest   acc 3 (signed out) > acc 1\n");
  expect(s).toContain("accounts for guests   Work\n");
  expect(s.split("\n").at(-1)).toContain("p - accounts");
  await send(state, backend, press("p", { text: "p" }));
  expect(state.devicesView!.accounts?.rows).toEqual([
    { id: "old", on: true },
    { id: "default", on: true },
    { id: "work", on: false },
  ]);
  await send(state, backend, press("space", { text: " " }));
  await send(state, backend, press("down"));
  await send(state, backend, press("down"));
  await send(state, backend, press("space", { text: " " }));
  await send(state, backend, press("up", { shift: true }));
  s = shot(state).text;
  expect(s).toMatchSnapshot();
  expect(await send(state, backend, press("enter"))).toEqual([
    { kind: "guestAccounts", device: "aaa", profiles: ["work", "default"] },
  ]);
  expect(state.devicesView!.accounts).toBeUndefined();
  state.devicesView!.selected = "guestAccounts";
  await send(state, backend, press("enter"));
  expect(state.devicesView!.accounts?.rows[0]).toEqual({ id: "work", on: true });
  await send(state, backend, press("escape"));
  expect(state.devicesView!.accounts).toBeUndefined();
});

test("the owner's note editor wraps a long line in the prompt box", async () => {
  const state = testState(90, 16);
  state.notes = { type: "notes", devices: {} };
  const { backend } = fakeBackend(state);
  state.editor = { text: "/note", cursor: 5 };
  await send(state, backend, press("enter"));
  devicesArrived(state, [], []);
  await send(state, backend, press("enter"));
  const long = "words that keep going ".repeat(8).trim();
  state.editor = { text: long, cursor: long.length };
  const shown = shot(state).text;
  expect(shown.split("\n").every((l) => Bun.stringWidth(l) <= 90)).toBe(true);
  const rows = shown.split("\n");
  const from = rows.findIndex((l) => l.includes("Note for every guest")) + 1;
  // As every prompt does, it breaks at the edge, and nothing is cut.
  const typed = rows.slice(from, from + 4).map((l) => l.slice(l.indexOf("│") + 4).trimEnd());
  expect(typed.join("").replaceAll(" ", "")).toBe(long.replaceAll(" ", ""));
  expect(shown).not.toContain("…");
});
