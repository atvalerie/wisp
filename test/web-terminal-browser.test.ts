import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { serveWeb } from "../src/web/serve.ts";
import { startFake, tempDir } from "./support/harness.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-terminal-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  dir?.[Symbol.dispose]();
});

/** A page paired with a fake core by `ticket` options, in a new session in the temp folder. */
async function opened(ticketFor: Record<string, unknown> = {}, width = 390) {
  dir = tempDir();
  const { out } = await builtWeb(BROWSER!);
  const fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 4000 }),
  });
  stops.push(() => fake.core.stop());
  const owner = await fake.client();
  const { ticket } = (await owner.request({ type: "create_ticket", ...ticketFor })) as unknown as { ticket: string };
  const server = serveWeb(out, 0);
  stops.push(() => server.stop(true));
  const page = await launch(BROWSER!);
  stops.push(() => page.close());
  if (width !== 390)
    await page.cdp("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.goto(`http://127.0.0.1:${server.port}/?pair#${ticket}`);
  await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
  await page.click('[data-pair="ticket"]');
  return { page, owner };
}

async function newSession(page: Awaited<ReturnType<typeof opened>>["page"]) {
  await page.until(`document.querySelector("#new-cwd")`);
  await page.fill("#new-cwd", dir.path);
  await page.click('form.new button[type="submit"]');
  await page.until(`!document.querySelector("#session").hidden`);
}

async function say(page: Awaited<ReturnType<typeof opened>>["page"], text: string) {
  const before = await page.evaluate<number>(`document.querySelectorAll("#turns .end:not(.working)").length`);
  await page.fill("#prompt", text);
  await page.click("[data-send]");
  await page.until(`document.querySelectorAll("#turns .end:not(.working)").length > ${before}`);
}

test.skipIf(!BROWSER)(
  "the bar has the terminal's segments in its order, wraps rather than scrolls, and opens their pickers",
  async () => {
    const { page } = await opened({}, 1000);
    // A notice is the bar's last segment, and goes when its time is up.
    await page.until(`document.querySelector("#bar > .notice")?.textContent.startsWith("paired as")`);
    await newSession(page);
    await page.until(`!document.querySelector(".notice")`);
    await say(page, "context");
    await say(page, "limits");
    await page.until(`document.querySelector('#bar [aria-label="usage 7d"]')`);
    const texts = await page.evaluate<string[]>(`[...document.querySelectorAll("#bar > *")].map((e) => e.textContent)`);
    const at = (re: RegExp) => texts.findIndex((t) => re.test(t));
    const order = [
      /^Fake 1$/,
      /^(Ask|default)$/,
      /^~?\//,
      /^ctx ━+ 21k\/1M$/,
      /^5h ━+ 72%/,
      /^7d ━+ 66%/,
      /^on 127\.0\.0\.1$/,
    ].map(at);
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    // Wrapped, not scrolled: every segment is inside the page's width.
    expect(
      await page.evaluate<boolean>(
        `[...document.querySelectorAll("#bar > *")].every((e) => e.getBoundingClientRect().right <= innerWidth)`,
      ),
    ).toBe(true);

    await page.click('#bar [data-sheet="model"]');
    await page.until(`document.querySelector(".sheet .sheet-head span")?.textContent === "Model"`);
    await page.until(`document.activeElement?.matches(".sheet [data-pick]")`);
    await page.click(".sheet [data-close]");
    await page.click('#bar [data-sheet="mode"]');
    await page.until(`document.querySelector(".sheet .sheet-head span")?.textContent === "Mode"`);
    await page.click(".sheet [data-close]");
    await page.click('#bar [aria-label="usage 5h"]');
    await page.until(`document.body.dataset.screen === "usage" && document.querySelector(".usage")`);
    expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
  },
);

test.skipIf(!BROWSER)(
  "a slash lists the terminal's commands and the agent's, filtered as typed, picked by arrows and enter, and @ lists files",
  async () => {
    const { page } = await opened();
    mkdirSync(join(dir.path, "src"));
    writeFileSync(join(dir.path, "notes.md"), "n");
    await newSession(page);
    const labels = `[...document.querySelectorAll("#complete .opt-label")].map((e) => e.textContent)`;

    await page.fill("#prompt", "/");
    await page.until(`${labels}.includes("/compact")`);
    const all = await page.evaluate<string[]>(labels);
    expect(all.slice(0, 3)).toEqual(["/model", "/effort", "/sub-model"]);
    expect(all).toContain("/review");
    for (const here of ["/invite", "/share", "/rewind", "/mcp", "/stats"]) expect(all).toContain(here);
    for (const gone of ["/settings", "/folder", "/quit", "/exit"]) expect(all).not.toContain(gone);
    expect(await page.evaluate<string>(`document.querySelector("#complete .opt-desc").textContent`)).toBe(
      "model and effort",
    );

    await page.fill("#prompt", "/mo");
    await page.until(`${labels}.join() === "/model,/mode,/sub-model"`);
    const key = (k: string) =>
      page.evaluate(
        `document.querySelector("#prompt").dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(k)}, code: ${JSON.stringify(k)}, bubbles: true, cancelable: true }))`,
      );
    await key("ArrowDown");
    await page.until(`document.querySelector("#complete .opt.sel .opt-label")?.textContent === "/mode"`);
    await key("Enter");
    await page.until(`document.querySelector(".sheet .sheet-head span")?.textContent === "Mode"`);
    expect(await page.evaluate<string>(`document.querySelector("#prompt").value`)).toBe("");
    await page.click(".sheet [data-close]");

    await page.fill("#prompt", "/rev");
    await page.until(`${labels}.join() === "/review"`);
    await page.click("#complete [data-complete]");
    await page.until(`document.querySelector("#prompt").value === "/review "`);
    await page.until(`document.querySelector("#complete").hidden`);

    await page.fill("#prompt", "look at @no");
    await page.until(`${labels}.includes("notes.md")`);
    await key("Enter");
    await page.until(`document.querySelector("#prompt").value === "look at @notes.md "`);
    await page.fill("#prompt", "/ren");
    await page.until(`${labels}.join() === "/rename"`);
    await key("Enter");
    await page.until(`document.querySelector("#retitle")`);
    await page.evaluate(
      `document.querySelector("#retitle").value = "Parser work"; document.querySelector("form.retitle").requestSubmit()`,
    );
    await page.until(`document.querySelector("#top .title")?.textContent === "Parser work"`);

    await page.fill("#prompt", "/mo");
    await page.until(`!document.querySelector("#complete").hidden`);
    await key("Escape");
    await page.until(`document.querySelector("#complete").hidden`);
  },
);

test.skipIf(!BROWSER)(
  "an approval shows the terminal's keys and what each does, y answers it, and a plan shows open with its own words",
  async () => {
    const { page } = await opened({}, 1440);
    await newSession(page);
    await page.fill("#prompt", "write");
    await page.click("[data-send]");
    await page.until(`document.querySelector(".question:not(.settled) .choice")`);
    const choices = await page.evaluate<string[]>(
      `[...document.querySelectorAll(".question .choice")].map((c) => c.innerText.replace(/\\s+/g, " "))`,
    );
    expect(choices[0]).toBe("y Allow this once");
    expect(choices.at(-1)).toBe("n Reject the agent is told no");
    await page.evaluate(
      `document.querySelector("#prompt").dispatchEvent(new KeyboardEvent("keydown", { key: "y", code: "KeyY", bubbles: true, cancelable: true }))`,
    );
    await page.until(`document.querySelector(".question.settled")`);

    await page.fill("#prompt", "planned");
    await page.click("[data-send]");
    await page.until(`document.querySelector('details.tool[open] .tool-body .md')`);
    const words = await page.evaluate<string[]>(
      `[...document.querySelectorAll(".question .choice-label")].map((e) => e.textContent)`,
    );
    expect([words[0], words.at(-1)]).toEqual(["approve the plan", "keep planning"]);
  },
);

test.skipIf(!BROWSER)(
  "conversation text selects and copies cleanly: an answer and a code block copy their own text, a diff without its gutter",
  async () => {
    const { page } = await opened({}, 1440);
    await newSession(page);
    await say(page, "hello");
    await say(page, "edit");
    await say(page, "denied");
    await page.evaluate(
      `Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t) => { window.copied = t; } } })`,
    );
    await page.click("#turns .message [data-copy]");
    await page.until(`window.copied === "Hello"`);

    await page.evaluate(
      `[...document.querySelectorAll("details.tool > summary")].find((s) => s.textContent.includes("rm -rf")).click()`,
    );
    await page.until(`document.querySelector(".tool-body .codeblock")`);
    await page.click(".tool-body .codeblock [data-copy]");
    await page.until(`window.copied === "rm -rf build"`);

    await page.evaluate(
      `[...document.querySelectorAll("details.tool > summary")].find((s) => s.textContent.includes("b.txt")).click()`,
    );
    await page.until(`document.querySelector(".tool-body .diff .hunk")`);
    const selected = await page.evaluate<string>(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".tool-body .diff .hunk"));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return getSelection().toString();
    })()`);
    expect(selected.split("\n").filter(Boolean)).toEqual(["one", "two", "three", "THREE", "3", "four", "five"]);
    expect(
      await page.evaluate<string>(`getComputedStyle(document.querySelector("#turns .message")).userSelect`),
    ).not.toBe("none");
    // A code block's copy button adds no words to a selection across it.
    const across = await page.evaluate<string>(`(() => {
      const range = document.createRange();
      range.selectNodeContents(document.querySelector(".tool-body .codeblock"));
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      return getSelection().toString();
    })()`);
    expect(across.trim()).toBe("rm -rf build");
  },
);

test.skipIf(!BROWSER)(
  "the usage view lists each account's windows as `wisp limits` does, and refreshes them on a tap",
  async () => {
    const { page } = await opened({}, 1440);
    await newSession(page);
    await say(page, "limits");
    await page.click('#side [data-go="usage"]');
    await page.until(`document.querySelector('.usage[data-profile="default"] .window')`);
    const rows = await page.evaluate<string[]>(
      `[...document.querySelectorAll(".usage .window")].map((w) => w.innerText.replace(/\\s+/g, " "))`,
    );
    expect(rows[0]).toMatch(/^5 hours ━+ 28% used resets /);
    expect(rows[1]).toMatch(/^7 days ━+ 34% used resets /);
    await page.click("[data-refresh-limits]");
    await page.until(`document.querySelector(".notice")?.textContent === "refreshing"`);
  },
);

test.skipIf(!BROWSER)("a guest's usage view has no refresh, which the core refuses it", async () => {
  const { page } = await opened({ worker: true });
  await page.until(`document.querySelector(".conn.connected") && document.body.innerText.includes("No sessions yet")`);
  // A phone lists the usage in a sheet over the page.
  await page.click('[data-go="usage"]');
  await page.until(`document.querySelector(".sheet-usage .usage")`);
  expect(await page.evaluate<number>(`document.querySelectorAll("[data-refresh-limits]").length`)).toBe(0);
});
