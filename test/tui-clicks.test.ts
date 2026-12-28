import { expect, test } from "bun:test";
import type { Device } from "../src/protocol.ts";
import { devicesArrived } from "../src/tui/devices.ts";
import { handle } from "../src/tui/input.ts";
import { infoArrived } from "../src/tui/settings-screen.ts";
import type { State } from "../src/tui/state.ts";
import { FAKE_QUESTIONS } from "./support/fake.ts";
import { feed, HOME, opened, session, shot, testState } from "./support/tui.ts";
import { fakeBackend, press, send, sessionState, typeText } from "./support/tui-pickers.ts";
import { INFO, opened as settingsOpened } from "./support/tui-settings.ts";

/** A left click on the first cell of `text` where it is drawn now, the `nth` place it shows. */
function click(state: State, text: string, nth = 0) {
  const rows = shot(state).grid.rows();
  const found = rows.flatMap((r, y) => (r.includes(text) ? [{ y, x: r.indexOf(text) }] : []))[nth];
  if (!found) throw new Error(`${text} is not on screen:\n${shot(state).text}`);
  return handle(state, { type: "mouse", button: "left", release: false, x: found.x, y: found.y });
}

function asked(body: object) {
  const state = testState(110, 32);
  opened(state, session("s1", `${HOME}/Projects/wisp`, "question", 1));
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "question" },
    { type: "tool_call", agent: "a1", call: "c1", name: "Bash", title: "Bash: rm -rf build", input: {} },
    { type: "asked", agent: "a1", ask: "q1", call: "c1", title: "Run rm -rf build?", ...body } as never,
  ]);
  return state;
}

test("the agent's questions answer by clicks: an option, two of a multiple choice, the send tab, then send", () => {
  const state = asked({
    title: "Which colour do you prefer?",
    choices: [{ id: "dismiss", label: "Dismiss", kind: "reject" }],
    questions: FAKE_QUESTIONS,
  });
  click(state, "Red  loud");
  expect(shot(state).text).toContain("[ ] Small");
  click(state, "Small");
  click(state, "Large");
  expect(shot(state).text).toContain("[x] Large");
  click(state, "send");
  expect(click(state, "enter - send")).toEqual([
    {
      kind: "answer",
      session: "s1",
      ask: "q1",
      choice: "answer",
      answers: [{ picked: ["Red"] }, { picked: ["Small", "Large"] }],
    },
  ]);
});

test("a permission question answers by a click on its choice in the prompt box", () => {
  const state = asked({
    choices: [
      { id: "yes", label: "Allow", kind: "allow" },
      { id: "no", label: "Reject", kind: "reject" },
    ],
  });
  const rows = shot(state).grid.rows();
  const last = rows.findLastIndex((r) => r.includes("Reject"));
  const x = rows[last]!.lastIndexOf("Reject");
  expect(handle(state, { type: "mouse", button: "left", release: false, x, y: last })).toEqual([
    { kind: "answer", session: "s1", ask: "q1", choice: "no" },
  ]);
});

test("on /devices a click picks a row, a second click on it is enter, and the keys under the screen click", async () => {
  const state = sessionState(120, 30);
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/devices");
  await send(state, backend, press("enter"));
  const phone: Device = {
    id: "d4e5f6",
    key: "22".repeat(32),
    name: "phone",
    added: state.now,
    approver: false,
    connected: true,
  };
  devicesArrived(state, [phone], []);
  click(state, "invite");
  expect(state.devicesView!.selected).toBe("workerTicket");
  expect(state.panel).toBeUndefined();
  click(state, "invite");
  expect(state.panel?.kind).toBe("invite");
  state.panel = undefined;
  click(state, "phone");
  expect(state.devicesView!.selected).toBe("device.d4e5f6");
  click(state, "r - rename");
  expect(state.devicesView!.input?.id).toBe("device.d4e5f6");
  state.devicesView!.input = undefined;
  click(state, "escape - back");
  expect(state.devicesView).toBeUndefined();
});

test("on /settings a second click on a switch is enter, so it writes the one key", async () => {
  const { state } = await settingsOpened(110, 50);
  infoArrived(state, structuredClone(INFO));
  click(state, "sidebarShown");
  expect(state.settingsView!.selected).toBe("layout.sidebarShown");
  expect(click(state, "sidebarShown")).toEqual([
    { kind: "writeConfig", edits: [{ table: "layout", key: "sidebarShown", value: false }] },
  ]);
});
