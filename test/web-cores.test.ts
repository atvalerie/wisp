import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { channel, pair } from "../src/client/channel.ts";
import type { KnownCore } from "../src/client/cores.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { IntroducedCore } from "../src/protocol.ts";
import { openSheet, picked } from "../src/web/actions.ts";
import { coreState, slotOf } from "../src/web/cores.ts";
import { storedCores } from "../src/web/identity.ts";
import { answerOffer, introduce, offered, openDevices, pickCore, startIntroducing } from "../src/web/introduce.ts";
import { startLink } from "../src/web/link.ts";
import type { Deps } from "../src/web/pairing.ts";
import { initialState } from "../src/web/state.ts";
import { memoryStore } from "../src/web/store.ts";
import { toHex } from "../src/wire/bytes.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { relay } from "./support/relay.ts";
import { device } from "./support/remote.ts";

setDefaultTimeout(20_000);

let dir: ReturnType<typeof tempDir>;
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
  dir?.[Symbol.dispose]();
});

async function until(check: () => boolean, ms = 8000) {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
}
const ask = (c: { request(body: never): Promise<unknown> }, body: unknown) => c.request(body as never) as Promise<any>;

async function core(name: string, remote: object): Promise<{ fake: FakeCore; owner: Watched }> {
  const fake = await startFake(join(dir.path, name), {
    remote,
    remoteLayer: remoteLayer({ handshakeMs: 4000, relayBackoff: { minMs: 30, maxMs: 200 } }),
  });
  cleanup.push(() => fake.core.stop());
  return { fake, owner: await fake.client() };
}

/** Two real cores, desk behind a relay and lab on loopback, and a page's key paired with both. */
async function twoCores(approver = false) {
  dir = tempDir();
  const r = relay();
  cleanup.push(() => r.stop());
  const desk = await core("desk", { relay: r.url });
  const lab = await core("lab", { listen: "127.0.0.1:0" });
  while (!(await ask(desk.owner, { type: "core_info" })).remote.relay?.connected) await Bun.sleep(20);
  const keyPair = generateKeyPair();
  const cores: KnownCore[] = [];
  for (const [name, c] of [
    ["desk", desk],
    ["lab", lab],
  ] as const) {
    const { ticket } = await ask(c.owner, { type: "create_ticket", approver });
    const done = await pair({ keyPair, name: "phone", ticket, client: "wisp web" });
    if (!done.ok) throw new Error(done.reason);
    cores.push({ name, key: done.coreKey, addresses: done.addresses, added: 1 });
  }
  const state = initialState("http://127.0.0.1", cores);
  const link = startLink(state, {
    dial: (k) => channel(k, keyPair, "wisp web"),
    changed: () => {},
    delays: [0.05],
    introduced: (via, by, list) => offered(state, via, by, list),
  });
  cleanup.push(() => link.stop());
  link.attachCore("desk");
  link.connectAll();
  const store = memoryStore();
  await store.set("cores", cores);
  const d: Deps = {
    state,
    link,
    store,
    keyPair,
    page: { protocol: "http:", host: "127.0.0.1", local: true },
    changed: () => {},
  };
  const live = (name: string) => slotOf(state, name).conn.state === "connected";
  await until(() => live("desk") && live("lab"));
  return { r, desk, lab, state, link, d, keyPair, live };
}

const urlOf = async (owner: Watched) => `ws://${(await ask(owner, { type: "core_info" })).remote.address}/`;

test("every paired core is connected at once, one through a relay, each with its own sessions, and opening one keeps the other", async () => {
  const { r, desk, lab, state, link, live } = await twoCores();
  const onDesk = (await ask(desk.owner, { type: "create_session", cwd: join(dir.path, "desk") })).session.id;
  const onLab = (await ask(lab.owner, { type: "create_session", cwd: join(dir.path, "lab") })).session.id;
  await until(() => slotOf(state, "desk").sessions.length === 1 && slotOf(state, "lab").sessions.length === 1);
  expect(slotOf(state, "desk").sessions.map((s) => s.id)).toEqual([onDesk]);
  expect(slotOf(state, "lab").sessions.map((s) => s.id)).toEqual([onLab]);
  await link.open(onLab, "lab");
  expect(state.core).toBe("lab");
  expect(state.open).toBe(onLab);
  expect(live("desk") && link.connected("desk")).toBe(true);
  await link.open(onDesk, "desk");
  expect(slotOf(state, "lab").open).toBe(onLab);
  r.stop();
  await until(() => slotOf(state, "desk").conn.state === "lost");
  expect(live("lab")).toBe(true);
  expect(coreState(slotOf(state, "desk").conn, Date.now())?.cls).toBe("c-warn");
  expect(coreState(slotOf(state, "lab").conn, Date.now())).toBeUndefined();
});

test("let a device into my other cores from the page: desk approves its key, then lab tells it", async () => {
  const { desk, lab, state, d } = await twoCores(true);
  const { ticket } = await ask(lab.owner, { type: "create_ticket" });
  const tablet = await device({ ticket, name: "tablet", url: await urlOf(lab.owner) });
  cleanup.push(() => tablet.close());
  await tablet.next((m) => m.type === "welcome");
  await openDevices(d, "lab");
  const target = state.devices!.list!.find((x) => x.name === "tablet")!;
  await startIntroducing(d, target.id);
  expect(state.devices!.introduce!.rows).toEqual([{ name: "desk", status: "ready", picked: false, already: false }]);
  pickCore(d, "desk");
  await introduce(d);
  expect(state.devices!.introduce!.rows[0]!.outcome).toEqual({ text: "approved", ok: true });
  expect(state.devices!.introduce!.result).toEqual({ text: "tablet was told.", ok: true });
  const said = (await tablet.next((m) => m.type === "introduced")) as unknown as {
    by: string;
    cores: IntroducedCore[];
  };
  expect(said.by).toBe("phone");
  expect(said.cores.map((c) => [c.name, c.key])).toEqual([["desk", state.cores[0]!.key]]);
  const listed = await ask(desk.owner, { type: "list_devices" });
  expect(listed.devices.find((x: { key: string }) => x.key === target.key)).toMatchObject({
    name: "tablet",
    approver: false,
  });
});

test("a core where the page is not an approver is shown as unavailable, with the reason", async () => {
  const { state, d } = await twoCores(false);
  await openDevices(d, "lab");
  expect(state.devices!.error).toBe(
    "Only the computer that runs the agents, and devices allowed to approve others, see this list.",
  );
});

test("an introduction to the page is kept only when agreed: the new core is stored pinned and connected, a conflict is left alone", async () => {
  const { lab, state, d, keyPair } = await twoCores();
  const other = await core("other", { listen: "127.0.0.1:0" });
  await ask(other.owner, { type: "approve_device", key: toHex(keyPair.publicKey), name: "phone" });
  const card = {
    name: "other",
    key: (await ask(other.owner, { type: "core_info" })).remote.key,
    addresses: [await urlOf(other.owner)],
  };
  const me = (await ask(lab.owner, { type: "list_devices" })).devices[0].id;
  await ask(lab.owner, { type: "introduce", device: me, cores: [card, { name: "desk", key: "cd".repeat(32) }] });
  await until(() => state.offers.length === 1);
  expect(state.offers[0]).toEqual({
    via: "lab",
    by: "this machine",
    cores: [
      { core: card, standing: "new" },
      { core: { name: "desk", key: "cd".repeat(32) }, standing: "conflict" },
    ],
  });
  expect((await storedCores(d.store)).map((c) => c.name)).toEqual(["desk", "lab"]);
  await answerOffer(d, true);
  expect((await storedCores(d.store)).map((c) => [c.name, c.key])).toEqual([
    ["desk", state.cores[0]!.key],
    ["lab", state.cores[1]!.key],
    ["other", card.key],
  ]);
  await until(() => slotOf(state, "other").conn.state === "connected");
  expect(slotOf(state, "desk").conn.state).toBe("connected");
});

test("declining an introduction keeps nothing", async () => {
  const { lab, state, d } = await twoCores();
  const me = (await ask(lab.owner, { type: "list_devices" })).devices[0].id;
  await ask(lab.owner, { type: "introduce", device: me, cores: [{ name: "far", key: "ef".repeat(32) }] });
  await until(() => state.offers.length === 1);
  await answerOffer(d, false);
  expect(state.offers).toEqual([]);
  expect((await storedCores(d.store)).map((c) => c.name)).toEqual(["desk", "lab"]);
});

test("offers are checked and judged again on agreeing: a bad one is dropped, only the newest per core waits, and a second offer cannot replace a key kept by the first", async () => {
  const store = memoryStore();
  const state = initialState("http://127.0.0.1", []);
  const d = { state, store, link: { connectAll() {} }, changed() {} } as unknown as Deps;
  offered(state, "lab", "x", [{ name: "far", key: "not hex" }]);
  expect(state.offers).toEqual([]);
  expect(state.notice?.text).toStartWith("An introduction through lab was dropped: ");
  offered(state, "lab", "old", [{ name: "far", key: "12".repeat(32) }]);
  offered(state, "lab", "new", [{ name: "far", key: "34".repeat(32) }]);
  offered(state, "desk", "other", [
    { name: "far", key: "56".repeat(32) },
    { name: "near", key: "34".repeat(32) },
  ]);
  expect(state.offers.map((o) => [o.via, o.by])).toEqual([
    ["lab", "new"],
    ["desk", "other"],
  ]);
  await answerOffer(d, true);
  await answerOffer(d, true);
  expect((await storedCores(store)).map((c) => [c.name, c.key])).toEqual([["far", "34".repeat(32)]]);
});

test("a sheet's options, or a change's reply, that come back after switching cores touch nothing of the core now shown", async () => {
  const state = initialState("http://127.0.0.1", []);
  state.core = "desk";
  state.open = "s1";
  let answer!: (r: unknown) => void;
  const asked: (string | undefined)[] = [];
  const link = {
    request: (_: unknown, name?: string) => {
      asked.push(name);
      return new Promise((r) => {
        answer = r;
      });
    },
  };
  const d = { state, link, changed() {} } as unknown as Deps;
  const opening = openSheet(d, "model");
  state.core = "lab";
  state.open = "s2";
  answer({ models: [{ id: "m", name: "M", description: "", efforts: [] }], modes: [], profiles: [] });
  await opening;
  expect(state.sheet).toBeUndefined();
  expect(state.options).toBeUndefined();
  state.core = "desk";
  state.open = "s1";
  state.options = { models: [], modes: [], profiles: [] };
  state.sheet = { title: "Mode", kind: "mode", options: [] };
  const picking = picked(d, "plan");
  state.core = "lab";
  const labOptions = { models: [], modes: [], profiles: [] };
  state.options = labOptions;
  answer({ type: "done" });
  await picking;
  expect(asked.at(-1)).toBe("desk");
  expect(state.options).toBe(labOptions);
});

test("a page dialling an introduced core that answers with another key than introduced is refused", async () => {
  const { lab, state, d } = await twoCores();
  offered(state, "desk", "x", [{ name: "posing", key: "9a".repeat(32), addresses: [await urlOf(lab.owner)] }]);
  await answerOffer(d, true);
  await until(() => slotOf(state, "posing").conn.state === "refused");
  expect(slotOf(state, "lab").conn.state).toBe("connected");
});
