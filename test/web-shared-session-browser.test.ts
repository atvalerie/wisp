import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { serveWeb } from "../src/web/serve.ts";
import { fakeDriver } from "./support/fake.ts";
import { startFake, tempDir } from "./support/harness.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-shared-session-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  dir?.[Symbol.dispose]();
});

test.skipIf(!BROWSER)("on the page @codex is picked from the list, and each prompt says who it went to", async () => {
  dir = tempDir();
  const codex = join(dir.path, "codex");
  mkdirSync(codex);
  const { out } = await builtWeb(BROWSER!);
  const fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 4000 }),
    profiles: [{ id: "gpt", agent: "codex", dir: codex }],
    makeDriver: (_, ctx) => {
      const driver = fakeDriver(ctx);
      const { prompt } = driver;
      driver.prompt = (text, images) => prompt(text.split("\n").at(-1)!, images);
      return driver;
    },
  });
  stops.push(() => fake.core.stop());
  const owner = await fake.client();
  const { ticket } = (await owner.request({ type: "create_ticket" })) as unknown as { ticket: string };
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
  const ended = (n: number) =>
    page.until(
      `document.querySelectorAll("#turns .turn").length === ${n} && !document.querySelector("#turns .end.working")`,
    );
  await page.fill("#prompt", "hello");
  await page.click("[data-send]");
  await ended(1);
  const heads = () =>
    page.evaluate<string[]>(`[...document.querySelectorAll("#turns .prompt")].map((p) => p.textContent)`);
  expect((await heads())[0]).not.toContain("to Claude");

  await page.fill("#prompt", "@cod");
  await page.until(`document.querySelector("#complete")?.textContent.includes("ask Codex, here")`);
  await page.fill("#prompt", "@codex hello");
  await page.click("[data-send]");
  await ended(2);
  const said = await heads();
  expect(said[0]).toContain(" to Claude");
  expect(said[1]).toContain(" to Codex");
  expect(page.logs.filter((l) => /Content.Security.Policy|exception|^error/i.test(l))).toEqual([]);
});
