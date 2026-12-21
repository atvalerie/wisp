import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { copyFileSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { serveWeb } from "../src/web/serve.ts";
import { decodeTicket, encodeTicket } from "../src/wire/pairing.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
import { relay } from "./support/relay.ts";
import { tcpProxy } from "./support/tcp-proxy.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
let fake: FakeCore | undefined;
const stops: (() => unknown)[] = [];

afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
});

const ended = (n: number) =>
  `document.querySelectorAll("#turns .turn").length === ${n} && !document.querySelector("#turns .end.working")`;

async function until(check: () => boolean, ms = 5000) {
  for (const end = Date.now() + ms; !check(); await Bun.sleep(10)) if (Date.now() > end) throw new Error("timed out");
}

async function phone() {
  const page = await launch(BROWSER!);
  stops.push(() => page.close());
  return page;
}

type Page = Awaited<ReturnType<typeof phone>>;

/** Pairs by the ticket in the link, opens a new session, gets an answer and approves a write. */
async function pairPromptApprove(page: Page, origin: string, ticket: string, cwd: string, coreName = "") {
  await page.goto(`${origin}/?pair#${ticket}`);
  await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
  expect(await page.evaluate<string>("location.href")).toBe(`${origin}/`);
  await page.fill("#pair-name", "test phone");
  if (coreName) await page.fill("#pair-core", coreName);
  await page.click('[data-pair="ticket"]');
  await page.until(`document.querySelector(".conn.connected")`);
  await page.until(`document.querySelector("#new-cwd")`);
  await page.fill("#new-cwd", cwd);
  await page.click('form.new button[type="submit"]');
  await page.until(`!document.querySelector("#session").hidden`);
  await page.fill("#prompt", "hello");
  await page.click("[data-send]");
  await page.until(`document.querySelector("#turns .message")?.textContent === "Hello"`);
  await page.until(ended(1));
  await page.fill("#prompt", "write");
  await page.click("[data-send]");
  await page.until(`document.querySelector(".choice.allow")`);
}

/** The built page, then a core with `remote` settings, which may name a relay serving that page. */
async function built() {
  dir = tempDir();
  const { out, sizes } = await builtWeb(BROWSER!);
  expect(sizes["app.js"]!).toBeLessThan(224 * 1024);
  expect(sizes["sw.js"]!).toBeLessThan(8 * 1024);
  return out;
}

async function core(remote: object) {
  fake = await startFake(join(dir.path, "core"), {
    remote,
    remoteLayer: remoteLayer({ handshakeMs: 4000, relayBackoff: { minMs: 30, maxMs: 200 } }),
  });
  return fake.client();
}

const ticketOf = async (owner: Watched) =>
  ((await owner.request({ type: "create_ticket" })) as unknown as { ticket: string }).ticket;

test.skipIf(!BROWSER)(
  "on a phone-sized page from a relay: pair by ticket link, prompt, approve, lose the connection and resume",
  async () => {
    const out = await built();
    const rr = relay({ files: out });
    stops.push(() => rr.stop());
    const owner2 = await core({ relay: rr.url });
    await until(() => rr.cores().length === 1);

    const proxy = await tcpProxy(Number(new URL(rr.url).port));
    stops.push(proxy.stop);
    const origin = `http://127.0.0.1:${proxy.port}`;
    const t = decodeTicket(await ticketOf(owner2))!;
    const relayed = t.addresses
      .filter((a) => a.includes("/c/"))
      .map((a) => a.replace(new URL(rr.url).host, `127.0.0.1:${proxy.port}`));
    expect(relayed.length).toBe(1);
    const ticket = encodeTicket({ ...t, addresses: [...t.addresses.filter((a) => !a.includes("/c/")), ...relayed] });

    const page = await phone();
    await pairPromptApprove(page, origin, ticket, dir.path, "home");
    expect(await page.evaluate<string>(`document.querySelector(".conn").textContent`)).toBe("on home");
    const shot = join(dir.path, "phone.png");
    await page.screenshot(shot);
    if (process.env.WISP_SHOT) copyFileSync(shot, process.env.WISP_SHOT);
    await page.click(".choice.allow");
    await page.until(ended(2));
    expect(await page.evaluate<string>(`document.querySelector(".question .c-textMute").textContent`)).toStartWith(
      "answered: ",
    );

    const { sessions } = await owner2.request({ type: "list_sessions" });
    const before = proxy.accepted();
    proxy.cut();
    await until(() => proxy.accepted() > before, 10_000);
    await owner2.request({ type: "prompt", session: sessions[0]!.id, text: "count 3" });
    await page.until(`document.querySelector(".conn.connected")`, 20_000);
    await page.until(ended(3));
    expect(
      await page.evaluate<string[]>(`[...document.querySelectorAll("#turns .prompt-text")].map((e) => e.textContent)`),
    ).toEqual(["hello", "write", "count 3"]);
    expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
  },
);

test.skipIf(!BROWSER)("from wisp web on this machine the page dials the core's own address", async () => {
  const out = await built();
  const owner = await core({ listen: "127.0.0.1:0" });
  const server = serveWeb(out, 0);
  stops.push(() => server.stop(true));
  const origin = `http://127.0.0.1:${server.port}`;
  const page = await phone();
  await pairPromptApprove(page, origin, await ticketOf(owner), dir.path);
  await page.click(".choice.allow");
  await page.until(ended(2));
  expect(await page.evaluate<string>(`document.querySelector(".conn").textContent`)).toBe("on 127.0.0.1");
  expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
});

test.skipIf(!BROWSER)(
  "pairing by code keeps the core's key only after the person says the core showed the same code",
  async () => {
    const out = await built();
    const owner = await core({ listen: "127.0.0.1:0" });
    const address = (await owner.request({ type: "core_info" })).remote!.address!;
    const server = serveWeb(out, 0);
    stops.push(() => server.stop(true));
    const page = await phone();
    await page.goto(`http://127.0.0.1:${server.port}/`);
    for (const answer of ["no", "yes"]) {
      await page.until(`document.querySelector("#pair-address")`);
      await page.fill("#pair-address", address);
      await page.click('[data-pair="code"]');
      await page.until(`document.querySelector(".big-code")`);
      const shown = await page.evaluate<string>(`document.querySelector(".big-code").textContent`);
      await until(() => owner.statuses.some((s) => s.type === "devices" && s.pending.length > 0));
      const waiting = owner.statuses.flatMap((s) => (s.type === "devices" ? s.pending : [])).at(-1)!;
      expect(shown).toBe(`${waiting.code.slice(0, 4)} ${waiting.code.slice(4)}`);
      await owner.request({ type: "approve_device", pending: waiting.pending, name: "phone" } as never);
      await page.until(`document.querySelector('[data-confirm="${answer}"]')`);
      expect(await page.evaluate<string>(`document.querySelector("#main .big-code").textContent`)).toBe(shown);
      expect(await page.evaluate<string>(`document.querySelector("#main p:not(.big-code)").textContent`)).toBe(
        "Did 127.0.0.1 show this code, and did you approve it?",
      );
      await page.click(`[data-confirm="${answer}"]`);
      if (answer === "no") {
        await page.until(`document.querySelector("[role=alert]")`);
        expect(await page.evaluate<string>(`document.querySelector("[role=alert]").textContent`)).toBe(
          "nothing was stored. Something answered at that address that was not your core, or the codes differed",
        );
        expect(
          await page.evaluate<number>(
            `new Promise((r) => { const o = indexedDB.open("wisp"); o.onsuccess = () => { const g = o.result.transaction("kv").objectStore("kv").get("cores"); g.onsuccess = () => r((g.result ?? []).length); }; })`,
          ),
        ).toBe(0);
        expect(((await owner.request({ type: "list_devices" })) as unknown as { devices: unknown[] }).devices).toEqual(
          [],
        );
        owner.statuses.length = 0;
      }
    }
    await page.until(`document.querySelector(".conn.connected")`);
  },
);

test.skipIf(!BROWSER)(
  "the pickers' sheets, a tool unfolded, a queued prompt taken back, Cancel, and a core renamed",
  async () => {
    const out = await built();
    const owner = await core({ listen: "127.0.0.1:0" });
    const server = serveWeb(out, 0);
    stops.push(() => server.stop(true));
    const origin = `http://127.0.0.1:${server.port}`;
    const page = await phone();
    await pairPromptApprove(page, origin, await ticketOf(owner), dir.path);
    await page.click(".choice.allow");
    await page.until(ended(2));

    await page.click("details.tool summary");
    await page.until(
      `[...document.querySelectorAll("details.tool[open] pre.out")].some((p) => p.textContent === "wrote hello.txt")`,
    );

    const configured = () => fake!.factory.drivers[0]!.configured;
    const pick = async (sheet: string, title: string, option: string) => {
      await page.click(`[data-sheet="${sheet}"]`);
      await page.until(`document.querySelector(".sheet .sheet-head span")?.textContent === ${JSON.stringify(title)}`);
      await page.evaluate(
        `[...document.querySelectorAll(".sheet [data-pick]")].find((b) => b.querySelector(".row-title").textContent === ${JSON.stringify(option)}).click()`,
      );
    };
    await pick("model", "Model", "Fake 1");
    await page.until(`document.querySelector(".sheet .sheet-head span")?.textContent === "Effort for Fake 1"`);
    await page.evaluate(
      `[...document.querySelectorAll(".sheet [data-pick]")].find((b) => b.textContent === "high").click()`,
    );
    await page.until(`!document.querySelector(".sheet")`);
    await until(() => configured().some((c) => c.model === "fake-1" && c.effort === "high"));
    await pick("mode", "Mode", "Plan");
    await until(() => configured().some((c) => c.mode === "plan"));
    // The picked sheet's last frame can still be on screen: reopening waits for it to go.
    await page.until(`!document.querySelector(".sheet")`);
    // One account: the bar has no account to pick, as the terminal's has none.
    expect(await page.evaluate<boolean>(`!document.querySelector('[data-sheet="account"]')`)).toBe(true);
    await page.click(`[data-sheet="mode"]`);
    await page.until(`document.querySelector(".sheet .sheet-head span")?.textContent === "Mode"`);
    await page.click(".sheet [data-close]");
    await page.until(`!document.querySelector(".sheet")`);

    await page.fill("#prompt", "hang");
    await page.click("[data-send]");
    await page.until(`document.querySelector("[data-cancel]")`);
    await page.fill("#prompt", "hello");
    await page.click("[data-send]");
    await page.until(`document.querySelector("#queue .queued-text")?.textContent === "hello"`);
    await page.click("[data-unqueue]");
    await page.until(`!document.querySelector("#queue .queued")`);
    await page.click("[data-cancel]");
    await page.until(ended(3));
    expect(await page.evaluate<string>(`[...document.querySelectorAll("#turns .end")].at(-1).textContent`)).toStartWith(
      "cancelled",
    );

    await page.evaluate(`window.prompt = () => "desk"`);
    await page.click('[data-go="cores"]');
    await page.until(`document.querySelector("[data-rename]")`);
    await page.click("[data-rename]");
    await page.until(`document.querySelector(".conn").textContent === "on desk"`);
    expect(await page.evaluate<string>(`document.querySelector(".row-sub").textContent`)).toMatch(
      /^(connected|connecting) {3}key [0-9a-f]{12}$/,
    );
    await page.evaluate(`window.confirm = () => true`);
    await page.click('[data-forget="desk"]');
    await page.until(`document.querySelector(".notice")?.textContent === "forgot desk"`);
    expect(((await owner.request({ type: "list_devices" })) as unknown as { devices: unknown[] }).devices).toEqual([]);
    expect(await page.evaluate<number>(`document.querySelectorAll("[data-forget]").length`)).toBe(0);
    expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
  },
);

test.skipIf(!BROWSER)(
  "a page frozen in the background is cut by the core for silence, and comes back with what it missed",
  async () => {
    const out = await built();
    fake = await startFake(join(dir.path, "core"), {
      remote: { listen: "127.0.0.1:0" },
      remoteLayer: remoteLayer({ handshakeMs: 4000, silenceMs: 1500 }),
    });
    const owner = await fake.client();
    const server = serveWeb(out, 0);
    stops.push(() => server.stop(true));
    const origin = `http://127.0.0.1:${server.port}`;
    const page = await phone();
    await pairPromptApprove(page, origin, await ticketOf(owner), dir.path);
    await page.click(".choice.allow");
    await page.until(ended(2));
    const cuts = () => fake!.notes.filter((n) => /cut .*silent for/.test(n)).length;
    const before = cuts();
    await page.lifecycle("frozen");
    await until(() => cuts() > before, 5000);
    const { sessions } = await owner.request({ type: "list_sessions" });
    await owner.request({ type: "prompt", session: sessions[0]!.id, text: "count 3" });
    await page.lifecycle("active");
    await page.until(`document.querySelector(".conn.connected")`, 20_000);
    await page.until(ended(3), 20_000);
    expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
  },
);
