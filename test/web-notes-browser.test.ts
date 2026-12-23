import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { serveWeb } from "../src/web/serve.ts";
import { startFake, tempDir } from "./support/harness.ts";
import { browserFor, builtWeb, launch } from "./support/web-browser.ts";

setDefaultTimeout(90_000);

const BROWSER = browserFor("web-notes-browser.test.ts");
let dir: ReturnType<typeof tempDir>;
const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0).reverse()) await stop();
  dir?.[Symbol.dispose]();
});

test.skipIf(!BROWSER)("on the page /notes opens the session's notes, typed in live with the terminal", async () => {
  dir = tempDir();
  const { out } = await builtWeb(BROWSER!);
  const fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer({ handshakeMs: 4000 }),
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

  await page.fill("#prompt", "/notes");
  const row = `[...document.querySelectorAll("#complete [data-complete]")].find((b) => b.innerText.includes("/notes"))`;
  await page.until(row);
  await page.evaluate(`${row}.click()`);
  await page.until(`document.querySelector(".sheet [data-note-new]")`);
  await page.click(".sheet [data-note-new]");
  await page.until(`document.querySelector(".sheet textarea[data-note-text]")`);
  const { sessions } = (await owner.request({ type: "list_sessions" })) as { sessions: { id: string }[] };
  const session = sessions[0]!.id;
  await owner.request({ type: "attach", session, from: 0 });
  await page.fill(".sheet textarea[data-note-text]", "buy milk");
  const typed = async () => {
    for (let i = 0; i < 200; i++) {
      const got = owner.statuses.find((s) => s.type === "session_note_edit");
      if (got?.type === "session_note_edit") return got;
      await Bun.sleep(25);
    }
    throw new Error("the page's edit never came");
  };
  const edit = await typed();
  expect(edit.edit).toEqual({ at: 0, remove: 0, insert: "buy milk" });
  await owner.request({
    type: "edit_session_note",
    session,
    note: edit.note,
    version: edit.version,
    edit: { at: 0, remove: 0, insert: "Ann: " },
    tag: "terminal",
  });
  await page.until(`document.querySelector(".sheet textarea[data-note-text]").value === "Ann: buy milk"`);
  await page.click(".sheet [data-note-agent]");
  await page.until(`document.querySelector(".sheet [data-note-agent]").getAttribute("aria-pressed") === "true"`);
  expect(await page.evaluate<string>(`document.querySelector(".sheet [data-note-agent]").innerText`)).toBe(
    "for the agent",
  );
});
