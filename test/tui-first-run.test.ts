import { afterEach, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { plainFirstRun } from "../src/tui/first-run-plain.ts";
import { type FirstRunChoice, firstRunFlow } from "../src/tui/first-run-screen.ts";
import { Grid } from "../src/tui/grid.ts";
import { handle } from "../src/tui/input.ts";
import { runJoinEffect } from "../src/tui/join-app.ts";
import { drawJoin, type JoinView, joinInput, joinView } from "../src/tui/join-view.ts";
import { key } from "../src/tui/keys.ts";
import { encodeTicket } from "../src/wire/pairing.ts";
import type { JoinTarget } from "../src/worker/join.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { testState } from "./support/tui.ts";

const press = (name: string, mods: Record<string, boolean> = {}) => ({ type: "key" as const, key: key(name, mods) });
const TICKET = encodeTicket({
  id: new Uint8Array(16),
  secret: new Uint8Array(32),
  coreKey: new Uint8Array(32),
  addresses: ["ws://192.0.2.1:7420/"],
});
const screen = (v: JoinView, width = 90, height = 16) => {
  const grid = new Grid(width, height);
  drawJoin(v, grid, { x: 2, y: 1, width: width - 4, height: height - 2 });
  return grid.text();
};

test("the first-run screen says what wisp is and offers the ways in, joining first", () => {
  const here = joinView(true, "/home/ann/project");
  expect(screen(here)).toMatchSnapshot();
  joinInput(here, press("down"));
  expect(here.selected).toBe("local");
  expect(joinInput(here, press("enter"))).toEqual({ kind: "local" });
});

test("an invite is pasted or typed in place, trimmed, and refused here when it is not one", () => {
  const v = joinView(true, "/p");
  joinInput(v, { type: "paste", text: `  ${TICKET.slice(0, 20)}\n${TICKET.slice(20)}  \n` });
  expect([v.step, v.editor.text]).toEqual(["ticket", TICKET]);
  expect(joinInput(v, press("enter"))).toEqual({ kind: "pair", ticket: TICKET });
  const bad = joinView(true, "/p");
  joinInput(bad, press("enter"));
  for (const c of "hello") joinInput(bad, press(c, { text: c } as never));
  expect(joinInput(bad, press("enter"))).toBeUndefined();
  expect(screen(bad)).toContain("not an invite or a link: an invite starts with wisp1:");
  expect(screen(bad)).toContain("enter - join   escape - back");
  joinInput(bad, press("escape"));
  expect(bad.step).toBe("choose");
});

test("a failed pairing stays on the screen with the invite kept, and one that works is the whole setup", async () => {
  const v = joinView(true, "/home/ann/project");
  const answers: (JoinTarget | { problem: string })[] = [
    { problem: "could not pair: the ticket expired" },
    { core: { name: "bob" }, root: "/home/ann/project" } as JoinTarget,
  ];
  let chosen: FirstRunChoice | undefined;
  const step = firstRunFlow(
    v,
    { cwd: v.cwd, pair: async () => answers.shift()! },
    () => {},
    (c) => (chosen = c),
  );
  await step({ type: "paste", text: TICKET });
  await step(press("enter"));
  expect([v.step, v.error, v.editor.text]).toEqual(["ticket", "could not pair: the ticket expired", TICKET]);
  await step(press("enter"));
  expect(chosen).toMatchObject({ kind: "joined", target: { core: { name: "bob" } } });
});

test("a console that cannot draw gets the same choices as numbered lines", async () => {
  const said: string[] = [];
  const lines = ["7", "1", "hello", TICKET];
  const io = { out: (t: string) => void said.push(t), line: async () => lines.shift() };
  const chosen = await plainFirstRun({ cwd: "C:\\p", pair: async () => ({ core: { name: "bob" } }) as JoinTarget }, io);
  expect(chosen).toMatchObject({ kind: "joined" });
  expect(said.join("")).toContain("Joined bob.\n");
  expect(said.join("")).toContain("  1  Join with an invite or link\n  2  Run agents on this machine\n  3  Quit\n");
  expect(said.join("")).toContain("not an invite");
});

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
afterEach(async () => {
  await fake?.core.stop();
  dir?.[Symbol.dispose]();
});

test("/join in the client pairs with a real invite and adds that computer beside the others", async () => {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), { remote: { listen: "127.0.0.1:0" }, remoteLayer: remoteLayer() });
  const owner = await fake.client();
  const { ticket } = (await owner.request({ type: "create_ticket" })) as unknown as { ticket: string };
  const state = testState(110, 24);
  state.editor = { text: "/join", cursor: 5 };
  handle(state, press("enter"));
  expect(state.joinView?.alone).toBe(false);
  handle(state, press("enter"));
  handle(state, { type: "paste", text: ticket });
  const effects = handle(state, press("enter"));
  expect(effects).toEqual([{ kind: "pairInvite", ticket }]);
  mkdirSync(join(dir.path, "here"));
  state.joinView!.cwd = join(dir.path, "here");
  const added: string[] = [];
  await runJoinEffect(
    state,
    effects[0] as never,
    () => {},
    (name) => added.push(name),
  );
  expect(added).toHaveLength(1);
  expect(state.joinView).toBeUndefined();
  expect(state.notice?.text).toBe(`joined ${added[0]}`);
}, 30_000);

test("/join takes a session link too, and opens its session on that computer", async () => {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), { remote: { listen: "127.0.0.1:0" }, remoteLayer: remoteLayer() });
  const owner = await fake.client();
  mkdirSync(join(dir.path, "here"));
  const made = (await owner.request({ type: "create_session", cwd: join(dir.path, "here") })) as unknown as {
    session: { id: string };
  };
  const { link } = (await owner.request({ type: "share_link", session: made.session.id, on: true })) as unknown as {
    link: string;
  };
  const state = testState(110, 24);
  state.editor = { text: "/join", cursor: 5 };
  handle(state, press("enter"));
  handle(state, press("enter"));
  handle(state, { type: "paste", text: `https://relay.example.org/#${link}` });
  const effects = handle(state, press("enter"));
  expect(effects).toEqual([{ kind: "pairInvite", ticket: `https://relay.example.org/#${link}` }]);
  const added: [string, string | undefined][] = [];
  await runJoinEffect(
    state,
    effects[0] as never,
    () => {},
    (name, session) => added.push([name, session]),
  );
  expect(added).toEqual([[expect.any(String), made.session.id]]);
  expect(state.joinView).toBeUndefined();
}, 30_000);
