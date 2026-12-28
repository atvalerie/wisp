import { expect, test } from "bun:test";
import { addCore, scoped } from "../src/tui/cores.ts";
import { handle } from "../src/tui/input.ts";
import { shot } from "./support/tui.ts";
import { fakeBackend, press, send, sessionState, typeText } from "./support/tui-pickers.ts";

/** A device paired with four made-up computers, each standing in its own way. */
function paired() {
  const state = sessionState(120, 30);
  state.local = false;
  state.owner = false;
  state.core = "nook";
  state.connection = { state: "connected" };
  state.reach = "own";
  const stand = {
    lab: { state: "lost" as const, retryAt: state.now + 3000 },
    box: { state: "removed" as const, reason: "box no longer lets this device in" },
    pi: { state: "waiting" as const },
  };
  for (const [name, connection] of Object.entries(stand)) addCore(state, name).connection = connection;
  state.pairings = () => [
    { name: "nook", addresses: ["wss://relay.example/c/abc"] },
    { name: "lab", addresses: ["ws://192.168.1.20:7420/"] },
    { name: "box", addresses: ["ws://10.0.0.2:7420/"] },
    { name: "pi", addresses: ["ws://10.0.0.3:7420/"] },
    { name: "old", addresses: ["ws://10.0.0.4:7420/"] },
  ];
  return state;
}

test("/devices lists the computers this device is connected to, each with how it is reached and how it stands, and a guest sees nothing more", async () => {
  const state = paired();
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/devices");
  expect(await send(state, backend, press("enter"))).toEqual([]);
  expect(shot(state).text).toMatchSnapshot();
});

test("on a pairing row f asks once and y forgets it, enter switches to it, and the invite key opens the join view", async () => {
  const state = paired();
  const { backend } = fakeBackend(state);
  await typeText(state, backend, "/devices");
  await send(state, backend, press("enter"));
  expect(handle(state, press("f"))).toEqual([]);
  expect(shot(state).text).toContain("forget nook?   y/n");
  expect(handle(state, press("n"))).toEqual([]);
  expect(state.devicesView!.forgetting).toBeUndefined();
  handle(state, press("f"));
  expect(handle(state, press("y"))).toEqual([{ kind: "forgetCore", name: "nook" }]);
  handle(state, press("down"));
  expect(state.devicesView!.selected).toBe("pairing.lab");
  handle(state, press("enter"));
  expect(state.at).toBe("lab");
  scoped(state, "lab").devicesView = undefined;
  state.at = "";
  await typeText(state, backend, "/devices");
  await send(state, backend, press("enter"));
  handle(state, press("i"));
  expect(state.joinView).toBeDefined();
});

test("the only computer removed this device: the sidebar and the main pane say so, a prompt is refused, and f forgets it", async () => {
  const state = sessionState(100, 20);
  const { backend } = fakeBackend(state);
  state.local = false;
  state.owner = false;
  state.core = "nook";
  state.open = undefined;
  state.connection = { state: "removed", reason: "nook removed this device", retryAt: state.now + 60_000 };
  expect(shot(state).text).toMatchSnapshot();
  await typeText(state, backend, "hello");
  await send(state, backend, press("enter"));
  expect([state.notice?.text, state.editor.text]).toEqual(["nook removed this device", "hello"]);
  state.editor = { text: "", cursor: 0 };
  expect(handle(state, press("f"))).toEqual([{ kind: "forgetCore", name: "nook" }]);
});

test("a device that may not approve is not offered /invite, and typed it answers in one sentence", async () => {
  const state = sessionState(100, 20);
  const { backend } = fakeBackend(state);
  state.local = false;
  state.owner = false;
  state.core = "nook";
  await typeText(state, backend, "/");
  const offered = state.panel!.rows!.map((r) => r.label);
  expect(offered).not.toContain("/invite");
  expect(offered).toContain("/devices");
  state.panel = undefined;
  state.editor = { text: "/invite", cursor: 7 };
  await send(state, backend, press("enter"));
  expect(state.notice?.text).toBe("invites are made on nook");
});

test("the owner's approver laptop, away from the computer that runs the agents, makes invites", async () => {
  const state = sessionState(100, 20);
  const { backend } = fakeBackend(state);
  state.local = false;
  state.owner = true;
  state.core = "nook";
  await typeText(state, backend, "/");
  expect(state.panel!.rows!.map((r) => r.label)).toContain("/invite");
  state.panel = undefined;
  state.editor = { text: "/invite", cursor: 7 };
  await send(state, backend, press("enter"));
  expect((state.panel as { kind?: string } | undefined)?.kind).toBe("invite");
});
