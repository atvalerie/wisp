import { afterEach, expect, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(20_000);

import { join } from "node:path";
import { channel, pair } from "../src/client/channel.ts";
import { remoteLayer } from "../src/core/remote.ts";
import { draftPlace, shownDrafts } from "../src/web/drafts.ts";
import { startLink } from "../src/web/link.ts";
import { connText, initialState, type WebState } from "../src/web/state.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { relay } from "./support/relay.ts";
import { tcpProxy } from "./support/tcp-proxy.ts";

let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
const stops: (() => void)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await fake?.core.stop();
  fake = undefined;
  dir[Symbol.dispose]();
});

async function until(check: () => boolean, ms = 6000) {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
}

/** A real core on loopback, a browser-like device paired by ticket, reached through a cuttable proxy. */
async function paired() {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 2000 }),
  });
  const owner = await fake.client();
  const info = await owner.request({ type: "core_info" });
  const { ticket } = (await owner.request({ type: "create_ticket" })) as unknown as { ticket: string };
  const keyPair = generateKeyPair();
  const done = await pair({ keyPair, name: "phone", ticket, client: "wisp web" });
  if (!done.ok) throw new Error(done.reason);
  const proxy = await tcpProxy(Number(info.remote!.address!.split(":").at(-1)));
  stops.push(proxy.stop);
  const state = initialState("http://127.0.0.1", [
    { name: "home", key: done.coreKey, addresses: [`ws://127.0.0.1:${proxy.port}/`], added: 1 },
  ]);
  const seen: string[] = [];
  const link = startLink(state, {
    dial: (core) => channel(core, keyPair, "wisp web"),
    changed: () => void seen.push(state.conn.state),
    delays: [0.05],
    probeMs: 300,
  });
  stops.push(() => link.detachCore());
  link.attachCore("home");
  await until(() => state.conn.state === "connected");
  return { owner, state, link, proxy, seen };
}

const turns = (state: WebState) => state.views.get(state.open!)?.transcript.turns ?? [];

test("a page opens a session, prompts, answers a permission question and sees the turn end", async () => {
  const { state, link } = await paired();
  const created = await link.request({ type: "create_session", cwd: dir.path });
  await link.open(created!.session.id);
  expect(state.sessions.map((s) => s.id)).toContain(created!.session.id);
  await link.request({ type: "prompt", session: state.open!, text: "write" });
  await until(() => turns(state)[0]?.items.some((i) => i.kind === "question") ?? false);
  const question = turns(state)[0]!.items.find((i) => i.kind === "question")!;
  if (question.kind !== "question") throw new Error();
  await link.request({
    type: "answer",
    session: state.open!,
    ask: question.ask,
    choice: question.choices.find((c) => c.kind === "allow")!.id,
  });
  await until(() => !!turns(state)[0]!.ended);
  expect(question.answer).toBe("allow");
});

test("a dropped channel reconnects and resumes after the last event seen, with nothing twice", async () => {
  const { owner, state, link, proxy, seen } = await paired();
  const created = await link.request({ type: "create_session", cwd: dir.path });
  await link.open(created!.session.id);
  await link.request({ type: "prompt", session: state.open!, text: "hello" });
  await until(() => !!turns(state)[0]?.ended);
  seen.length = 0;
  proxy.cut();
  await until(() => seen.includes("lost"));
  await owner.request({ type: "prompt", session: state.open!, text: "count 3" });
  await until(() => state.conn.state === "connected");
  await until(() => !!turns(state)[1]?.ended);
  expect(turns(state).map((t) => t.prompt)).toEqual(["hello", "count 3"]);
});

test("back from the background, a channel gone silent is noticed by a quick check and replaced", async () => {
  const { state, link, proxy, seen } = await paired();
  proxy.freeze();
  seen.length = 0;
  await link.wake();
  await until(() => seen.includes("lost"));
  await until(() => state.conn.state === "connected");
  expect(link.connected()).toBe(true);
});

test("a computer that removed this device reads as removed, with what to do, and is dialled again only after a minute", async () => {
  const { owner, state } = await paired();
  const { devices } = (await owner.request({ type: "list_devices" })) as unknown as { devices: { id: string }[] };
  await owner.request({ type: "revoke_device", device: devices[0]!.id });
  await until(() => state.conn.state === "removed");
  expect(state.conn).toMatchObject({ state: "removed", reason: "home removed this device" });
  expect((state.conn as { retryAt: number }).retryAt - Date.now()).toBeGreaterThan(50_000);
  expect(connText(state)).toBe("home removed this device");
});

test("through a relay the core is not connected to, the page says so and keeps trying", async () => {
  dir = tempDir();
  const r = relay();
  stops.push(() => r.stop());
  const state = initialState("http://127.0.0.1", [
    { name: "home", key: "ab".repeat(32), addresses: [`${r.url}/c/${"ab".repeat(32)}`], added: 1 },
  ]);
  const seen: string[] = [];
  const link = startLink(state, {
    dial: (core) => channel(core, generateKeyPair(), "wisp web"),
    changed: () => void seen.push(JSON.stringify(state.conn)),
    delays: [0.05],
  });
  stops.push(() => link.detachCore());
  link.attachCore("home");
  await until(() => seen.filter((s) => s.includes("it is offline or not connected to this relay")).length >= 2);
  expect(state.conn.state).not.toBe("refused");
});

test("the page shows what the others attached type, and sends its own", async () => {
  const { owner, state, link } = await paired();
  const created = await link.request({ type: "create_session", cwd: dir.path });
  const session = created!.session.id;
  await owner.request({ type: "attach", session, from: 0 });
  await owner.request({ type: "draft", session, text: "before the page came" });
  await link.open(session);
  await until(() => shownDrafts(state).length === 1);
  expect(shownDrafts(state)[0]!.text).toBe("before the page came");
  await owner.request({ type: "draft", session, text: `${"long ".repeat(40)}end` });
  await until(() => shownDrafts(state)[0]!.text.endsWith("end"));
  const shown = shownDrafts(state)[0]!.text;
  expect(shown.startsWith("…")).toBe(true);
  expect(shown.length).toBe(121);

  expect(draftPlace(state)).toEqual({ core: "home", session });
  const seen = owner.statuses.length;
  await link.ask({ type: "draft", session, text: "from the page" });
  await until(() => owner.statuses.slice(seen).some((s) => s.type === "draft" && s.text === "from the page"));
  const mine = owner.statuses.find((s) => s.type === "draft" && s.text === "from the page");
  expect(mine).toMatchObject({ name: "phone" });

  await owner.request({ type: "prompt", session, text: "go" });
  await until(() => shownDrafts(state).length === 0);
});
