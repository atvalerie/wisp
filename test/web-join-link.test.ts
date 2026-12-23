import { afterEach, expect, setDefaultTimeout, test } from "bun:test";

setDefaultTimeout(20_000);

import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { channel } from "../src/client/channel.ts";
import { remoteLayer } from "../src/core/remote.ts";
import { joinLink, WHO_KEY } from "../src/web/join-link.ts";
import { startLink } from "../src/web/link.ts";
import type { Deps } from "../src/web/pairing.ts";
import { initialState } from "../src/web/state.ts";
import { memoryStore } from "../src/web/store.ts";
import { toHex } from "../src/wire/bytes.ts";
import { generateKeyPair } from "../src/wire/noise.ts";
import { decodeLink } from "../src/wire/pairing.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
const stops: (() => void)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0)) stop();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
  dir = undefined;
});

async function until(check: () => boolean, ms = 6000) {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(5)) if (Date.now() > end) throw new Error("timed out");
}

/** A real core on loopback with two sessions, one shared by link. */
async function shared() {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 2000 }),
  });
  const owner = await fake.client();
  const home = join(dir.path, "home");
  mkdirSync(home);
  const ask = (body: object) => owner.request(body as never) as Promise<any>;
  const session = (await ask({ type: "create_session", cwd: home })).session.id as string;
  await ask({ type: "create_session", cwd: home });
  const { link } = await ask({ type: "share_link", session, on: true });
  return { ask, session, link: link as string };
}

/** A page served by `wisp web` on this machine, which may dial the core's own address. */
function page(link: string, who: string): Deps {
  const state = initialState("http://127.0.0.1", []);
  const keyPair = generateKeyPair();
  const store = memoryStore();
  const live = startLink(state, { dial: (core) => channel(core, keyPair, "wisp web"), changed: () => {} });
  stops.push(() => live.stop());
  state.joining = { link, who };
  state.screen = "join";
  return {
    state,
    link: live,
    store,
    keyPair,
    page: { protocol: "http:", host: "127.0.0.1", local: true },
    changed() {},
  };
}

test("a session link keeps the core with the link and opens its one session, with no pairing", async () => {
  const { session, link } = await shared();
  const d = page(link, "ann");
  await joinLink(d);
  expect(d.state.joining).toBeUndefined();
  expect(await d.store.get(WHO_KEY)).toBe("ann");
  const kept = (await d.store.get<any[]>("cores"))!;
  expect(kept).toHaveLength(1);
  expect(kept[0].link).toMatchObject({ name: "ann" });
  expect(d.state.open).toBe(session);
  expect(d.state.screen).toBe("session");
  // The channel kept for later connects sends the link too: it sees only that session.
  await until(() => d.state.conn.state === "connected" && d.state.sessions.length > 0);
  expect(d.state.sessions.map((s) => s.id)).toEqual([session]);
  expect(d.state.welcome?.session).toBe(session);
});

test("a link turned off is refused with the core's reason and nothing is kept", async () => {
  const { ask, session, link } = await shared();
  await ask({ type: "share_link", session, on: false });
  const d = page(link, "ann");
  await joinLink(d);
  expect(d.state.joining).toMatchObject({ busy: false, error: expect.stringContaining("doesn't work anymore") });
  expect(await d.store.get("cores")).toBeUndefined();
  expect(d.state.screen).toBe("join");
});

test("a core kept already gets the link added, under the name it has", async () => {
  const { session, link } = await shared();
  const d = page(link, "ann");
  const coreKey = toHex(decodeLink(link)!.coreKey);
  const home = { name: "home", key: coreKey, addresses: decodeLink(link)!.addresses, added: 1 };
  await d.store.set("cores", [home]);
  d.state.cores = [home];
  await joinLink(d);
  const kept = (await d.store.get<any[]>("cores"))!;
  expect(kept).toHaveLength(1);
  expect(kept[0]).toMatchObject({ name: "home", link: { name: "ann" } });
  expect(d.state.core).toBe("home");
  expect(d.state.open).toBe(session);
});
