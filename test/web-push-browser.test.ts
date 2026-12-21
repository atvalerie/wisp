import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";
import { relay } from "./support/relay.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-push-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
});

async function until(check: () => boolean, ms = 10_000) {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(20)) if (Date.now() > end) throw new Error("timed out");
}

/** Swaps each registration's push manager for one that makes a real P-256 key and an endpoint at `service`. */
const stubPush = (service: string) => `(() => {
  window.violations = [];
  document.addEventListener("securitypolicyviolation", (e) => violations.push(e.violatedDirective + " " + e.blockedURI));
  const subs = new Map();
  const b64 = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
  const manager = (scope) => ({
    getSubscription: async () => subs.get(scope) ?? null,
    subscribe: async (o) => {
      const pair = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]);
      const keys = { p256dh: b64(await crypto.subtle.exportKey("raw", pair.publicKey)), auth: b64(crypto.getRandomValues(new Uint8Array(16))) };
      const endpoint = "${service}/push/" + crypto.randomUUID();
      const sub = { endpoint, options: { applicationServerKey: new Uint8Array(o.applicationServerKey).buffer, userVisibleOnly: true }, toJSON: () => ({ endpoint, expirationTime: null, keys }), unsubscribe: async () => subs.delete(scope) };
      subs.set(scope, sub);
      return sub;
    },
  });
  Object.defineProperty(ServiceWorkerRegistration.prototype, "pushManager", { get() { return manager(this.scope); } });
})();`;

test.skipIf(!BROWSER)(
  "from a relay's page: notifications turn on from a tap, reach the core, show a push from the worker and turn off",
  async () => {
    dir = tempDir();
    const { out } = await builtWeb(BROWSER!);
    const pushes: { path: string; encoding: string | null; vapid: boolean; size: number }[] = [];
    const service = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (r) => {
        pushes.push({
          path: new URL(r.url).pathname,
          encoding: r.headers.get("content-encoding"),
          vapid: /^vapid t=/.test(r.headers.get("authorization") ?? ""),
          size: (await r.arrayBuffer()).byteLength,
        });
        return new Response(null, { status: 201 });
      },
    });
    stops.push(() => service.stop(true));
    const rr = relay({ files: out });
    stops.push(() => rr.stop());
    fake = await startFake(join(dir.path, "core"), {
      remote: { relay: rr.url },
      remoteLayer: remoteLayer({
        handshakeMs: 4000,
        relayBackoff: { minMs: 30, maxMs: 200 },
        pushTestHosts: [`127.0.0.1:${service.port}`],
      }),
    });
    const owner = await fake.client();
    await until(() => rr.cores().length === 1);
    const info = await owner.request({ type: "core_info" });
    const short = info.remote!.key!.slice(0, 8);
    const { ticket } = (await owner.request({ type: "create_ticket" })) as unknown as { ticket: string };
    const origin = `http://127.0.0.1:${new URL(rr.url).port}`;

    const page = await launch(BROWSER!);
    stops.push(() => page.close());
    await page.cdp("Browser.grantPermissions", { origin, permissions: ["notifications"] }, true);
    await page.beforeLoad(stubPush(`http://127.0.0.1:${service.port}`));
    await page.goto(`${origin}/#${ticket}`);
    await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
    await page.fill("#pair-core", "home");
    await page.click('[data-pair="ticket"]');
    await page.until(`document.querySelector(".conn.connected")`);

    await page.click('[data-go="cores"]');
    await page.until(`document.querySelector(".push-state")?.textContent.startsWith("Notifications are off.")`);
    await page.click('[data-push="on"]');
    await page.until(`document.querySelector(".push-state.on")`);
    await page.until(`document.querySelector(".push-cores")?.textContent === "home: on"`);
    expect(
      await page.evaluate<string[]>(`navigator.serviceWorker.getRegistrations().then((rs) => rs.map((r) => r.scope))`),
    ).toEqual([`${origin}/push/${short}/`]);

    await page.click('[data-push="test"]');
    await until(() => pushes.length === 1);
    expect(pushes[0]).toMatchObject({ encoding: "aes128gcm", vapid: true });
    expect(pushes[0]!.path).toStartWith("/push/");
    await page.until(`document.querySelector(".notice")?.textContent === "home sent a test notification"`);

    await page.click('[data-push-kind="completed"]');
    await page.until(`document.querySelector('[data-push-kind="completed"]').getAttribute("aria-pressed") === "false"`);

    await page.cdp("ServiceWorker.enable");
    await until(() => page.registrations.some((r) => r.scopeURL === `${origin}/push/${short}/` && !r.isDeleted));
    const registrationId = page.registrations.find((r) => r.scopeURL === `${origin}/push/${short}/`)!.registrationId;
    // A push handed to a worker not yet active is dropped without a word.
    const active = `navigator.serviceWorker.getRegistration("${origin}/push/${short}/").then((r) => r?.active?.state === "activated")`;
    for (const end = Date.now() + 10_000; !(await page.evaluate<boolean>(active)); await Bun.sleep(50))
      if (Date.now() > end) throw new Error("the worker never became active");
    const { session } = await owner.request({ type: "create_session", cwd: dir.path });
    const id = session.id;
    const deliver = (sid: string) =>
      page.cdp("ServiceWorker.deliverPushMessage", {
        origin,
        registrationId,
        data: JSON.stringify({
          v: 1,
          kind: "needs_you",
          session: sid,
          title: "refactor parser",
          core: short,
          tag: `wisp-${short}-${sid}`,
        }),
      });
    const shown = `navigator.serviceWorker.getRegistration("${origin}/push/${short}/").then((r) => r.getNotifications()).then((ns) => ns.map((n) => [n.title, n.body, n.tag]))`;
    const notes = async (until: (ns: string[][]) => boolean) => {
      let ns: string[][] = [];
      for (const end = Date.now() + 10_000; Date.now() < end; await Bun.sleep(100)) {
        ns = await page.evaluate<string[][]>(shown);
        if (until(ns)) return ns;
      }
      throw new Error(`notifications stayed ${JSON.stringify(ns)}`);
    };
    await deliver(id);
    expect(await notes((ns) => ns.length > 0)).toEqual([
      ["wisp on home", "refactor parser needs you", `wisp-${short}-${id}`],
    ]);

    await page.goto(`${origin}/?core=${short[0]}&session=${id}`);
    await page.until(`document.querySelector(".conn.connected")`);
    expect(await page.evaluate<boolean>(`document.querySelector("#session").hidden`)).toBe(true);
    expect(await page.evaluate<string>("location.search")).toBe("");
    await page.goto(`${origin}/?core=${short}&session=${id}`);
    await page.until(`!document.querySelector("#session").hidden && document.querySelector(".conn.connected")`);
    expect(await page.evaluate<string>("location.search")).toBe(`?core=${short}&session=${id}`);
    await notes((ns) => ns.length === 0);
    await deliver(id);
    await deliver("other");
    expect(await notes((ns) => ns.length > 0)).toEqual([
      ["wisp on home", "refactor parser needs you", `wisp-${short}-other`],
    ]);
    await page.click('[data-go="cores"]');
    await page.until(`location.search === ""`);
    await page.until(`document.querySelector(".push-state.on")`);

    await page.click('[data-push="off"]');
    await page.until(`document.querySelector(".push-state.off")`);
    await until(() => page.registrations.some((r) => r.registrationId === registrationId && r.isDeleted));
    expect(await page.evaluate<number>(`navigator.serviceWorker.getRegistrations().then((rs) => rs.length)`)).toBe(0);
    expect(await page.evaluate<string[]>("window.violations")).toEqual([]);
    expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
  },
);

test.skipIf(!BROWSER)("a page out of sight lets its session go, so a finished turn is pushed at once", async () => {
  dir = tempDir();
  const { out } = await builtWeb(BROWSER!);
  const pushes: string[] = [];
  const service = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (r) => {
      pushes.push(new URL(r.url).pathname);
      return new Response(null, { status: 201 });
    },
  });
  stops.push(() => service.stop(true));
  const rr = relay({ files: out });
  stops.push(() => rr.stop());
  fake = await startFake(join(dir.path, "core"), {
    remote: { relay: rr.url },
    remoteLayer: remoteLayer({
      handshakeMs: 4000,
      relayBackoff: { minMs: 30, maxMs: 200 },
      pushTestHosts: [`127.0.0.1:${service.port}`],
    }),
  });
  const owner = await fake.client();
  await until(() => rr.cores().length === 1);
  const { session } = await owner.request({ type: "create_session", cwd: dir.path, title: "watched" });
  const { ticket } = (await owner.request({ type: "create_ticket" })) as unknown as { ticket: string };
  const origin = `http://127.0.0.1:${new URL(rr.url).port}`;
  const page = await launch(BROWSER!);
  stops.push(() => page.close());
  await page.cdp("Browser.grantPermissions", { origin, permissions: ["notifications"] }, true);
  // A page can be told it is hidden: what iOS says when the phone locks or the app goes away.
  await page.beforeLoad(`${stubPush(`http://127.0.0.1:${service.port}`)}
    window.__hidden = false;
    Object.defineProperty(document, "visibilityState", { get: () => (window.__hidden ? "hidden" : "visible") });`);
  await page.goto(`${origin}/#${ticket}`);
  await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
  await page.fill("#pair-core", "home");
  await page.click('[data-pair="ticket"]');
  await page.until(`document.querySelector(".conn.connected")`);
  await page.click('[data-go="cores"]');
  await page.until(`document.querySelector('[data-push="on"]')`);
  await page.click('[data-push="on"]');
  await page.until(`document.querySelector(".push-cores")?.textContent === "home: on"`);
  await page.click(".drawer-button");
  await page.until(`document.querySelector('[data-open="${session.id}"]')`);
  await page.click(`[data-open="${session.id}"]`);
  await page.until(`document.body.dataset.screen === "session"`);
  const ends = `document.querySelectorAll("#turns .end:not(.working)").length`;

  // In sight and watching: nothing is pushed.
  await owner.request({ type: "prompt", session: session.id, text: "hello" });
  await page.until(`${ends} === 1`);
  await Bun.sleep(2500);
  expect(pushes).toEqual([]);

  await page.evaluate(`window.__hidden = true; document.dispatchEvent(new Event("visibilitychange"))`);
  await Bun.sleep(200);
  await owner.request({ type: "prompt", session: session.id, text: "hello" });
  await until(() => pushes.length === 1, 8000);

  // Back in sight, the turn that ended meanwhile is there.
  await page.evaluate(`window.__hidden = false; document.dispatchEvent(new Event("visibilitychange"))`);
  await page.until(`${ends} === 2`);
});
