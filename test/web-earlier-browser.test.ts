import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { serveWeb } from "../src/web/serve.ts";
import { toHex } from "../src/wire/bytes.ts";
import { decodeTicket } from "../src/wire/pairing.ts";
import { startFake, tempDir } from "./support/harness.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-earlier-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  dir?.[Symbol.dispose]();
});

const prompts = `[...document.querySelectorAll("#turns .turn")].length`;
const earlier = `document.querySelector("#turns .earlier")?.textContent`;

test.skipIf(!BROWSER)(
  "a long session opens on its last turns, and scrolling to the top loads the rest in place",
  async () => {
    dir = tempDir();
    const core = join(dir.path, "core");
    const first = await startFake(core);
    const owner = await first.client();
    const { session } = await owner.request({ type: "create_session", cwd: dir.path });
    await first.core.stop();
    const log = join(first.data, "sessions", `${session.id}.jsonl`);
    let seq = (await Bun.file(log).text()).trim().split("\n").length;
    const add = (e: object) =>
      appendFileSync(log, `${JSON.stringify({ seq: seq++, at: 1, by: { kind: "core" }, ...e })}\n`);
    for (let n = 1; n <= 12; n++) {
      add({ type: "prompt", agent: "a1", by: { kind: "user", name: "val" }, text: `question ${n}` });
      add({ type: "message", agent: "a1", id: `m${n}`, text: `answer ${n} ${"word ".repeat(40_000)}` });
      add({ type: "turn_ended", agent: "a1", reason: "completed" });
    }
    const { out } = await builtWeb(BROWSER!);
    const fake = await startFake(core, {
      remote: { listen: "127.0.0.1:0" },
      remoteLayer: remoteLayer({ handshakeMs: 4000 }),
    });
    stops.push(() => fake.core.stop());
    const { ticket } = (await (await fake.client()).request({ type: "create_ticket", reach: "all" })) as unknown as {
      ticket: string;
    };
    const server = serveWeb(out, 0);
    stops.push(() => server.stop(true));
    const page = await launch(BROWSER!);
    stops.push(() => page.close());
    await page.goto(`http://127.0.0.1:${server.port}/?pair#${ticket}`);
    await page.until(`document.querySelector("#pair-ticket")?.value.startsWith("wisp1:")`);
    await page.click('[data-pair="ticket"]');
    await page.until(`document.querySelector("#new-cwd")`);
    // Straight to the session by its address, as a notification opens it.
    const short = toHex(decodeTicket(ticket)!.coreKey).slice(0, 8);
    await page.goto(`http://127.0.0.1:${server.port}/?core=${short}&session=${session.id}`);
    await page.until(`${earlier} === "10 earlier turns"`);
    await page.until(`${prompts} === 2 && document.querySelector("#turns .turn:last-child .end")`);
    // Where question 11 is on screen at the top, which loading the earlier turns keeps.
    const at = `[...document.querySelectorAll("#turns .turn")].find((t) => t.textContent.includes("question 11")).getBoundingClientRect().top`;
    await page.evaluate(`document.getElementById("turns").scrollTop = 0`);
    const before = await page.evaluate<number>(at);
    await page.until(`${earlier} === "5 earlier turns"`);
    await page.until(`${prompts} === 7`);
    expect(Math.abs((await page.evaluate<number>(at)) - before)).toBeLessThan(2);
  },
);
