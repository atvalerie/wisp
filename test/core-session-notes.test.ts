import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { remoteLayer } from "../src/core/remote.ts";
import { notesPath } from "../src/core/session-notes.ts";
import type { CoreMessage, RequestBody } from "../src/protocol.ts";
import { type FakeCore, isEvent, startFake, tempDir, type Watched } from "./support/harness.ts";
import { type Device, device } from "./support/remote.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
const open: Device[] = [];

afterEach(async () => {
  for (const d of open.splice(0)) d.close();
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
});

const ask = (c: Watched | Device, body: RequestBody) => c.request(body) as Promise<any>;
const code = (p: Promise<unknown>) =>
  p.then(
    () => "no error",
    (e: { code?: string }) => e.code,
  );

async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await Bun.sleep(5);
  return check();
}

const pushes = (c: Watched, type: CoreMessage["type"]) => c.statuses.filter((s) => s.type === type) as any[];

async function setup(remote = false) {
  dir = tempDir();
  fake = await startFake(
    join(dir.path, "core"),
    remote ? { remote: { listen: "127.0.0.1:0" }, remoteLayer: remoteLayer() } : {},
  );
  const home = join(dir.path, "home");
  mkdirSync(home);
  const ann = await fake.client();
  const session = (await ask(ann, { type: "create_session", cwd: home })).session.id as string;
  return { ann, session };
}

test("everyone attached gets the notes on attach and each change after, and two edits at once both land", async () => {
  const { ann, session } = await setup();
  const bob = await fake!.client();
  await ask(ann, { type: "attach", session, from: 0 });
  await until(() => pushes(ann, "session_notes").length > 0);
  expect(pushes(ann, "session_notes")).toEqual([{ type: "session_notes", session, notes: [] }]);
  const made = await ask(ann, { type: "create_session_note", session, text: "plan\u0007:\r\n" });
  expect(made.note).toMatchObject({ text: "plan:\n", version: 0, forAgent: false });
  const id = made.note.id;
  await ask(bob, { type: "attach", session, from: 0 });
  await until(() => pushes(bob, "session_notes").length > 0);
  expect(pushes(bob, "session_notes")[0].notes.map((n: { text: string }) => n.text)).toEqual(["plan:\n"]);

  // Both typed against version 0: bob's moves past ann's, and both see the same text.
  const one = ask(ann, {
    type: "edit_session_note",
    session,
    note: id,
    version: 0,
    edit: { at: 6, remove: 0, insert: "ann" },
    tag: "a",
  });
  const two = ask(bob, {
    type: "edit_session_note",
    session,
    note: id,
    version: 0,
    edit: { at: 0, remove: 4, insert: "Plan" },
    tag: "b",
  });
  expect(await one).toEqual({ type: "session_note_edited", version: 1 });
  expect(await two).toEqual({ type: "session_note_edited", version: 2 });
  expect(await until(() => pushes(ann, "session_note_edit").length === 2)).toBe(true);
  const edits = pushes(ann, "session_note_edit");
  expect(edits.map((e) => [e.version, e.tag])).toEqual([
    [1, "a"],
    [2, "b"],
  ]);
  expect(edits[1].edit).toEqual({ at: 0, remove: 4, insert: "Plan" });

  await ask(bob, { type: "set_session_note_agent", session, note: id, forAgent: true });
  expect(await until(() => pushes(ann, "session_note_agent").length === 1)).toBe(true);
  expect(pushes(ann, "session_note_agent")[0]).toMatchObject({ note: id, forAgent: true });

  const late = ask(ann, {
    type: "edit_session_note",
    session,
    note: id,
    version: 9,
    edit: { at: 0, remove: 0, insert: "x" },
    tag: "a",
  });
  expect(await code(late)).toBe("bad_request");
  const outside = { at: 99, remove: 0, insert: "x" };
  expect(
    await code(ask(ann, { type: "edit_session_note", session, note: id, version: 2, edit: outside, tag: "a" })),
  ).toBe("bad_request");
  await ask(ann, { type: "delete_session_note", session, note: id });
  expect(await until(() => pushes(bob, "session_note_deleted").length === 1)).toBe(true);
  expect(await code(ask(ann, { type: "delete_session_note", session, note: id }))).toBe("bad_request");
});

test("a note for the agent goes before the next prompt once per change, and the log keeps the prompt as typed", async () => {
  const { ann, session } = await setup();
  await ask(ann, { type: "attach", session, from: 0 });
  const note = (await ask(ann, { type: "create_session_note", session, text: "Use tabs.", forAgent: true })).note;
  await ask(ann, { type: "create_session_note", session, text: "Only for us" });
  await ask(ann, { type: "prompt", session, text: "hello" });
  await ann.waitFor(isEvent("turn_ended"));
  const driver = fake!.factory.drivers[0]!;
  expect(driver.texts[0]).toStartWith("<session-notes>\n");
  expect(driver.texts[0]).toContain(`<note id="${note.id}">\nUse tabs.\n</note>`);
  expect(driver.texts[0]).not.toContain("Only for us");
  expect(driver.texts[0]).toEndWith("</session-notes>\n\nhello");
  expect(ann.events().find((e) => e.type === "prompt")).toMatchObject({ text: "hello" });

  await ask(ann, { type: "prompt", session, text: "hello" });
  await until(() => driver.texts.length === 2);
  expect(driver.texts[1]).toBe("hello");
  await ask(ann, {
    type: "edit_session_note",
    session,
    note: note.id,
    version: 0,
    edit: { at: 4, remove: 4, insert: "spaces" },
    tag: "a",
  });
  await until(() => ann.events().filter((e) => e.type === "turn_ended").length === 2);
  await ask(ann, { type: "prompt", session, text: "hello" });
  await until(() => driver.texts.length === 3);
  expect(driver.texts[2]).toContain("Use spaces.");
});

test("notes are kept beside the session across a restart, and go with it when it is deleted", async () => {
  const { ann, session } = await setup();
  await ask(ann, { type: "create_session_note", session, text: "kept" });
  const path = notesPath(fake!.data, session);
  await fake!.core.stop();
  expect(JSON.parse(readFileSync(path, "utf8")).notes[0].text).toBe("kept");
  const data = fake!.data;
  fake = await startFake(join(dir!.path, "core"));
  expect(fake.data).toBe(data);
  const again = await fake.client();
  await ask(again, { type: "attach", session, from: 0 });
  expect(await until(() => pushes(again, "session_notes").length === 1)).toBe(true);
  expect(pushes(again, "session_notes")[0].notes[0].text).toBe("kept");
  await ask(again, { type: "delete_session", session });
  expect(existsSync(path)).toBe(false);
});

test("a guest may keep notes on its own sessions only", async () => {
  const { ann, session } = await setup(true);
  const { ticket } = await ask(ann, { type: "create_ticket", worker: true });
  const box = await device({ ticket, name: "box" });
  open.push(box);
  await box.next((m) => m.type === "welcome");
  await ask(box, { type: "offer_worker", name: "box", os: "linux", root: "/srv/box" });
  const theirs = (await ask(box, { type: "create_session", cwd: "/srv/box/app", worker: "box" })).session.id;
  expect(await code(ask(box, { type: "create_session_note", session, text: "hi" }))).toBe("forbidden");
  const made = await ask(box, { type: "create_session_note", session: theirs, text: "mine" });
  expect(made.note.by).toMatchObject({ kind: "user" });
});
