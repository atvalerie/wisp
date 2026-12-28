import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { serveWeb } from "../src/web/serve.ts";
import { startFake, tempDir } from "./support/harness.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-commands-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  dir?.[Symbol.dispose]();
});

/** A page paired by a ticket with `ticketFor`, in a new session in the temp folder. */
async function opened(ticketFor: Record<string, unknown> = {}) {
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
  await page.goto(`http://127.0.0.1:${server.port}/?pair#${ticket}`);
  await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
  await page.click('[data-pair="ticket"]');
  await page.until(`document.querySelector("#new-cwd")`);
  await page.fill("#new-cwd", dir.path);
  await page.click('form.new button[type="submit"]');
  await page.until(`!document.querySelector("#session").hidden`);
  return { page, owner };
}

type Page = Awaited<ReturnType<typeof opened>>["page"];

const labels = `[...document.querySelectorAll("#complete .opt-label")].map((e) => e.textContent)`;
const sheetTitle = `document.querySelector(".sheet .sheet-head span")?.textContent`;
const rows = `[...document.querySelectorAll(".sheet .row-title, .sheet .rows-heading")].map((e) => e.textContent)`;

/** Runs a command by picking it from the list, as a person does. */
async function command(page: Page, name: string) {
  await page.fill("#prompt", name);
  await page.until(`${labels}[0] === ${JSON.stringify(name)}`);
  await page.click("#complete [data-complete]");
}

async function pick(page: Page, label: string) {
  await page.evaluate(
    `[...document.querySelectorAll(".sheet [data-pick]")].find((b) => b.querySelector(".row-title")?.textContent === ${JSON.stringify(label)}).click()`,
  );
}

async function say(page: Page, text: string) {
  const before = await page.evaluate<number>(`document.querySelectorAll("#turns .end:not(.working)").length`);
  await page.fill("#prompt", text);
  await page.click("[data-send]");
  await page.until(`document.querySelectorAll("#turns .end:not(.working)").length > ${before}`);
}

test.skipIf(!BROWSER)("the owner's phone makes an invite for a guest, shown whole to copy", async () => {
  const { page } = await opened();
  await command(page, "/invite");
  await page.until(`${sheetTitle} === "Invite"`);
  expect(await page.evaluate<string[]>(rows)).toEqual(["Someone else", "My own computer"]);
  await pick(page, "Someone else");
  await page.until(`${sheetTitle} === "Invite for a guest"`);
  expect(await page.evaluate<string>(`document.querySelector(".sheet .row-title").textContent`)).toStartWith(
    "wisp join wisp1:",
  );
});

test.skipIf(!BROWSER)("a device that may not approve is not offered /invite or /mcp", async () => {
  const { page } = await opened({ approver: false });
  await page.fill("#prompt", "/");
  await page.until(`${labels}.includes("/rewind")`);
  const all = await page.evaluate<string[]>(labels);
  expect(all).not.toContain("/invite");
  expect(all).not.toContain("/mcp");
  expect(all).toContain("/share");
});

test.skipIf(!BROWSER)("/rewind lists the prompts, newest first, and a pick goes back", async () => {
  const { page } = await opened();
  await say(page, "hello");
  await say(page, "hello again");
  await command(page, "/rewind");
  await page.until(`${sheetTitle}?.startsWith("Rewind")`);
  expect(await page.evaluate<string[]>(rows)).toEqual(["hello again", "hello"]);
  await pick(page, "hello again");
  await page.until(`!document.querySelector(".sheet")`);
  await command(page, "/rewind");
  await page.until(`${sheetTitle}?.startsWith("Rewind")`);
  expect(await page.evaluate<string[]>(rows)).toEqual(["Undo the last rewind", "hello"]);
});

test.skipIf(!BROWSER)("/share offers not shared, the people and the link", async () => {
  const { page } = await opened();
  await command(page, "/share");
  await page.until(`${sheetTitle} === "Share"`);
  const shown = await page.evaluate<string[]>(rows);
  expect(shown[0]).toBe("Not shared");
  expect(shown).toContain("Link");
  expect(shown).toContain("Anyone with the link");
});
