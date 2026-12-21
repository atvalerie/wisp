import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { serveWeb } from "../src/web/serve.ts";
import { startFake, tempDir } from "./support/harness.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-phone-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  dir?.[Symbol.dispose]();
});

type Page = Awaited<ReturnType<typeof launch>>;

/** A phone with a touch screen, paired with a fake core, in a new session in the temp folder. */
async function phone(width = 390, height = 844) {
  dir = tempDir();
  const { out } = await builtWeb(BROWSER!);
  const fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 4000 }),
  });
  stops.push(() => fake.core.stop());
  const owner = await fake.client();
  // A session there puts the temp folder in the list.
  await owner.request({ type: "create_session", cwd: dir.path, title: "earlier" });
  const { ticket } = (await owner.request({ type: "create_ticket" })) as unknown as { ticket: string };
  const server = serveWeb(out, 0);
  stops.push(() => server.stop(true));
  const page = await launch(BROWSER!);
  stops.push(() => page.close());
  await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.cdp("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 2, mobile: true });
  await page.goto(`http://127.0.0.1:${server.port}/?pair#${ticket}`);
  await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
  await page.click('[data-pair="ticket"]');
  // No path to type: a folder, then its first row.
  const folder = `[data-place$="${dir.path}"]`;
  await page.until(`document.querySelector(${JSON.stringify(folder)})`);
  await page.click(folder);
  await page.until(`document.querySelector("[data-create-here]")?.offsetParent`);
  expect(await page.evaluate<boolean>(`!document.querySelector("#new-cwd")?.offsetParent`)).toBe(true);
  await page.click("[data-create-here]");
  await page.until(`!document.querySelector("#session").hidden`);
  return { page, owner };
}

async function say(page: Page, text: string) {
  const before = await page.evaluate<number>(`document.querySelectorAll("#turns .end:not(.working)").length`);
  await page.fill("#prompt", text);
  await page.click("[data-send]");
  await page.until(`document.querySelectorAll("#turns .end:not(.working)").length > ${before}`);
}

const box = (page: Page, sel: string) =>
  page.evaluate<{ top: number; bottom: number; left: number; right: number; height: number; width: number }>(
    `(() => { const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect(); return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, height: r.height, width: r.width }; })()`,
  );

async function touch(page: Page, from: [number, number], to: [number, number]) {
  const steps = 6;
  await page.cdp("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: from[0], y: from[1] }] });
  for (let i = 1; i <= steps; i++) {
    const x = from[0] + ((to[0] - from[0]) * i) / steps;
    const y = from[1] + ((to[1] - from[1]) * i) / steps;
    await page.cdp("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y }] });
  }
  await page.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
}

test.skipIf(!BROWSER)("on a phone the bar is one row, and a tap opens every segment in a sheet", async () => {
  const { page } = await phone();
  await say(page, "context");
  await say(page, "limits");
  await page.until(`document.querySelector("#bar-row .row-usage")?.textContent.endsWith("66%")`);
  expect(await page.evaluate<boolean>(`!document.querySelector("#bar").offsetParent`)).toBe(true);
  const row = await box(page, "#bar-row");
  expect(row.height).toBeLessThanOrEqual(44);
  expect(await page.evaluate<string>(`document.querySelector("#bar-row .row-left").textContent`)).toStartWith("Fake 1");

  await page.click("#bar-row");
  await page.until(`document.querySelector(".sheet-bar")`);
  const names = await page.evaluate<string[]>(
    `[...document.querySelectorAll(".bar-line .bar-name")].map((e) => e.textContent)`,
  );
  for (const name of ["model", "mode", "folder", "context", "5 hours", "7 days", "files", "computer"])
    expect(names).toContain(name);
  const heights = await page.evaluate<number[]>(
    `[...document.querySelectorAll(".bar-line")].map((e) => e.getBoundingClientRect().height)`,
  );
  expect(heights.every((h) => h >= 44)).toBe(true);
  // A row's segment opens what it opens on a wide screen.
  await page.click('.sheet-bar [data-sheet="model"]');
  await page.until(`document.querySelector(".sheet .sheet-head span")?.textContent === "Model"`);
  // Back closes the sheet before it leaves the page.
  await page.evaluate("history.back()");
  await page.until(`!document.querySelector(".sheet")`);
  expect(await page.evaluate<boolean>(`!document.querySelector("#session").hidden`)).toBe(true);
  expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
});

test.skipIf(!BROWSER)("the / button opens the commands as a sheet, filtered by what is typed", async () => {
  const { page } = await phone();
  await page.click("[data-slash]");
  await page.until(
    `!document.querySelector("#complete").hidden && document.querySelectorAll("#complete .opt").length > 5`,
  );
  const list = await box(page, "#complete");
  expect(list.height).toBeGreaterThan(844 * 0.4);
  expect(list.width).toBeGreaterThanOrEqual(388);
  const rows = await page.evaluate<number[]>(
    `[...document.querySelectorAll("#complete .opt")].map((e) => e.getBoundingClientRect().height)`,
  );
  expect(rows.every((h) => h >= 44)).toBe(true);
  // The description sits under the name, so nothing is cut at the side.
  const [label, desc] = await Promise.all([
    box(page, "#complete .opt .opt-label"),
    box(page, "#complete .opt .opt-desc"),
  ]);
  expect(desc.top).toBeGreaterThanOrEqual(label.bottom - 1);
  await page.fill("#prompt", "/ren");
  await page.until(
    `[...document.querySelectorAll("#complete .opt-label")].map((e) => e.textContent).join() === "/rename"`,
  );
  // A tap beside the sheet closes it.
  const turns = await box(page, "#turns");
  await page.cdp("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [{ x: 100, y: turns.top + 20 }],
  });
  await page.cdp("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.until(`document.querySelector("#complete").hidden`);
});

test.skipIf(!BROWSER)("an approval is a card over the prompt with a full-width button per answer", async () => {
  const { page, owner } = await phone();
  await page.fill("#prompt", "write");
  await page.click("[data-send]");
  await page.until(`document.querySelectorAll("#ask .card-choice").length === 3`);
  const words = await page.evaluate<string[]>(
    `[...document.querySelectorAll("#ask .card-choice")].map((e) => e.innerText.replace(/\\s+/g, " "))`,
  );
  expect(words).toEqual([
    "Allow this once",
    "Always allow and alike, without asking again",
    "Reject the agent is told no",
  ]);
  const composer = await box(page, "#composer");
  const sizes = await page.evaluate<{ h: number; w: number }[]>(
    `[...document.querySelectorAll("#ask .card-choice")].map((e) => ({ h: e.getBoundingClientRect().height, w: e.getBoundingClientRect().width }))`,
  );
  expect(sizes.every((s) => s.h >= 48 && s.w >= composer.width - 20)).toBe(true);
  // In sight without a scroll, above the prompt, and no letter keys on a touch screen.
  const [card, prompt] = await Promise.all([box(page, "#ask"), box(page, "#prompt")]);
  expect(card.bottom).toBeLessThanOrEqual(prompt.top);
  expect(card.top).toBeGreaterThan(0);
  expect(
    await page.evaluate<boolean>(`[...document.querySelectorAll(".choice .key")].every((k) => !k.offsetParent)`),
  ).toBe(true);
  // While the turn waits the one button stops it.
  expect(await page.evaluate<string>(`document.querySelector(".send-one").textContent`)).toBe("Stop");
  await page.click("#ask .card-choice.allow");
  await page.until(`!document.querySelector("#ask .card") && document.querySelector("#turns .end:not(.working)")`);
  expect(await page.evaluate<string>(`document.querySelector(".question .c-textMute").textContent`)).toBe(
    "answered: Allow",
  );
  void owner;
});

test.skipIf(!BROWSER)(
  "the agent's questions are a form: on a phone in the card over the prompt, else in the conversation",
  async () => {
    for (const width of [390, 1200]) {
      const { page } = await phone();
      // The wide page, once the session is open: the same page with the desktop layout.
      if (width > 768)
        await page.cdp("Emulation.setDeviceMetricsOverride", {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
      const form = width < 768 ? "#ask .ask-form" : "#turns .ask-form";
      await page.fill("#prompt", "question");
      await page.click("[data-send]");
      await page.until(`document.querySelector(${JSON.stringify(form)})?.offsetParent`);
      // One form in sight: the other layout's is hidden.
      expect(
        await page.evaluate<number>(`[...document.querySelectorAll(".ask-form")].filter((f) => f.offsetParent).length`),
      ).toBe(1);
      const options = await page.evaluate<string[]>(
        `[...document.querySelectorAll("${form} .ask-option")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())`,
      );
      expect(options).toEqual([
        "Blue calm and cool",
        "Red loud and warm",
        "Small phones",
        "Medium tablets",
        "Large desktops",
      ]);
      if (width < 768) {
        const composer = await box(page, "#composer");
        const row = await box(page, "#ask .ask-option");
        expect(row.height).toBeGreaterThanOrEqual(44);
        expect(row.width).toBeGreaterThan(composer.width - 40);
      }
      await page.click(`${form} input[value="Red"]`);
      await page.click(`${form} input[value="Small"]`);
      await page.fill(`${form} .ask-other[data-q="1"]`, "Huge");
      await page.click(`${form} button[type="submit"]`);
      await page.until(`[...document.querySelectorAll("#turns .message")].some((m) => m.textContent.includes("Red"))`);
      const said = await page.evaluate<string[]>(
        `[...document.querySelectorAll("#turns .question.settled .c-textMute")].map((e) => e.textContent)`,
      );
      expect(said).toEqual(["Red", "Small, Huge"]);
      expect(await page.evaluate<boolean>(`!document.querySelector(".ask-form")`)).toBe(true);
      if (width === 390) {
        for (const stop of stops.splice(0).reverse()) await stop();
        dir[Symbol.dispose]();
      }
    }
  },
);

test.skipIf(!BROWSER)("a swipe from the left edge opens the drawer, a swipe back closes it, as does back", async () => {
  const { page } = await phone();
  await touch(page, [4, 400], [260, 410]);
  await page.until(`document.body.classList.contains("drawer")`);
  const side = await box(page, "#side");
  expect(side.width).toBe(390);
  const rows = await page.evaluate<number[]>(
    `[...document.querySelectorAll("#side .row-main, #side .folder-row, #side .side-nav button")].map((e) => e.getBoundingClientRect().height)`,
  );
  expect(rows.every((h) => h >= 44)).toBe(true);
  await touch(page, [300, 400], [40, 410]);
  await page.until(`!document.body.classList.contains("drawer")`);
  await page.click(".drawer-button");
  await page.until(`document.body.classList.contains("drawer")`);
  await page.evaluate("history.back()");
  await page.until(`!document.body.classList.contains("drawer")`);
  expect(await page.evaluate<boolean>(`!document.querySelector("#session").hidden`)).toBe(true);
});

test.skipIf(!BROWSER)("at 320 px nothing scrolls the page sideways, long diffs and code included", async () => {
  const { page } = await phone(320, 568);
  await say(page, "wide");
  await say(page, "edit");
  await page.evaluate(`document.querySelectorAll("details.tool > summary").forEach((s) => s.click())`);
  await page.until(`document.querySelectorAll(".dl").length >= 4`);
  const wide = `document.documentElement.scrollWidth > innerWidth || [...document.querySelectorAll("body, #top, #turns, #composer, #bar-row, #side")].some((e) => e.scrollWidth > e.clientWidth + 1)`;
  expect(await page.evaluate<boolean>(wide)).toBe(false);
  // The long line scrolls inside its own box.
  expect(
    await page.evaluate<boolean>(`[...document.querySelectorAll(".diff")].some((e) => e.scrollWidth > e.clientWidth)`),
  ).toBe(true);
  for (const open of ["#bar-row", ".drawer-button"]) {
    await page.click(open);
    await Bun.sleep(250);
    expect(await page.evaluate<boolean>(wide)).toBe(false);
    await page.evaluate("history.back()");
    await page.until(`!document.querySelector(".sheet") && !document.body.classList.contains("drawer")`);
  }
});

test.skipIf(!BROWSER)(
  "with the keyboard up the prompt stays in sight, a question card and six lines included",
  async () => {
    const { page } = await phone();
    await page.fill("#prompt", "question");
    await page.click("[data-send]");
    await page.until(`document.querySelector("#ask .ask-form")?.offsetParent`);
    // The keyboard takes most of the screen: what Android does with resizes-content.
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 360,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await page.fill("#prompt", "a\nb\nc\nd\ne\nf\ng");
    await page.until(`document.body.classList.contains("keyboard")`);
    const [prompt, send, card] = await Promise.all([box(page, "#prompt"), box(page, ".send-one"), box(page, "#ask")]);
    expect(prompt.top).toBeGreaterThanOrEqual(48);
    expect(prompt.bottom).toBeLessThanOrEqual(360);
    expect(send.bottom).toBeLessThanOrEqual(360);
    expect(card.bottom).toBeLessThanOrEqual(prompt.top);
    expect(await page.evaluate<boolean>(`!document.querySelector("#bar-row").offsetParent`)).toBe(true);
    expect(await page.evaluate<boolean>(`!document.querySelector("#prompt-tools").offsetParent`)).toBe(true);
    expect(await page.evaluate<string>(`document.querySelector("#prompt").autocomplete`)).toBe("off");
    // The keyboard gone, the bar's row is back.
    await page.cdp("Emulation.setDeviceMetricsOverride", {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await page.until(`!document.body.classList.contains("keyboard")`);
  },
);

test.skipIf(!BROWSER)("the conversation follows new turns at its end, and stays put scrolled up", async () => {
  const { page, owner } = await phone();
  for (let i = 0; i < 4; i++) await say(page, "count 30");
  const session = await page.evaluate<string>(`new URLSearchParams(location.search).get("session")`);
  const where = `(() => { const t = document.querySelector("#turns"); return { top: t.scrollTop, gap: t.scrollHeight - t.scrollTop - t.clientHeight }; })()`;
  const another = async () => {
    const n = await page.evaluate<number>(`document.querySelectorAll("#turns .end:not(.working)").length`);
    // From another device, so nothing on this page asks for the end.
    await owner.request({ type: "prompt", session, text: "count 30" } as never);
    await page.until(`document.querySelectorAll("#turns .end:not(.working)").length > ${n}`);
    await Bun.sleep(200);
    return page.evaluate<{ top: number; gap: number }>(where);
  };
  expect((await page.evaluate<{ gap: number }>(where)).gap).toBeLessThan(2);
  expect((await another()).gap).toBeLessThan(2);
  await page.evaluate(`document.querySelector("#turns").scrollTop = 800`);
  await Bun.sleep(100);
  expect((await another()).top).toBe(800);
});

test.skipIf(!BROWSER)(
  "a long session title never scrolls the list sideways, and the screens row sits at the bottom",
  async () => {
    const { page, owner } = await phone();
    const cwd = dir.path;
    await owner.request({
      type: "create_session",
      cwd,
      title: "hi my xtool isnt working anymore,, can you look at it please",
    });
    // Enough to scroll, so the screens row has a list going under it.
    for (let i = 0; i < 16; i++) await owner.request({ type: "create_session", cwd, title: `session ${i}` });
    await page.click(".drawer-button");
    await page.until(
      `document.body.classList.contains("drawer") && document.querySelectorAll("#side .row.session").length >= 3`,
    );
    await Bun.sleep(250);
    const side = await page.evaluate<{ scroll: number; client: number }>(
      `(() => { const s = document.querySelector("#side"); return { scroll: s.scrollWidth, client: s.clientWidth }; })()`,
    );
    expect(side.scroll).toBeLessThanOrEqual(side.client);
    const [nav, list] = await Promise.all([box(page, ".side-nav"), box(page, "#side")]);
    expect(nav.height).toBeLessThan(60);
    expect(Math.abs(list.bottom - nav.bottom)).toBeLessThan(1);
  },
);

test.skipIf(!BROWSER)("on the sessions screen usage and keys open over the list, not under it", async () => {
  dir = tempDir();
  const { out } = await builtWeb(BROWSER!);
  const fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 4000 }),
  });
  stops.push(() => fake.core.stop());
  const owner = await fake.client();
  for (let i = 0; i < 12; i++) await owner.request({ type: "create_session", cwd: dir.path, title: `session ${i}` });
  const { ticket } = (await owner.request({ type: "create_ticket" })) as unknown as { ticket: string };
  const server = serveWeb(out, 0);
  stops.push(() => server.stop(true));
  const page = await launch(BROWSER!);
  stops.push(() => page.close());
  await page.cdp("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await page.cdp("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await page.goto(`http://127.0.0.1:${server.port}/?pair#${ticket}`);
  await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
  await page.click('[data-pair="ticket"]');
  // No session open: the list is the page.
  await page.until(`document.body.dataset.screen === "sessions" && document.querySelector("#side .row.session")`);
  for (const go of ["usage", "keys"]) {
    await page.click(`.side-nav [data-go="${go}"]`);
    await page.until(`document.querySelector(".sheet")`);
    await Bun.sleep(200);
    const sheet = await box(page, ".sheet");
    const x = Math.round(sheet.left + sheet.width / 2);
    const y = Math.round(sheet.top + 20);
    expect(await page.evaluate<boolean>(`!!document.elementFromPoint(${x}, ${y})?.closest(".sheet")`)).toBe(true);
    await page.evaluate("history.back()");
    await page.until(`!document.querySelector(".sheet")`);
  }
});
