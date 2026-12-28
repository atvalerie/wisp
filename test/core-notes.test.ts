import { afterEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanNote, NOTE_MAX } from "../src/core/notes.ts";
import { OWN_RULES } from "../src/core/reach.ts";
import { remoteLayer } from "../src/core/remote.ts";
import type { CoreMessage, RequestBody } from "../src/protocol.ts";
import { deviceId } from "../src/wire/pairing.ts";
import { type FakeCore, startFake, tempDir, type Watched } from "./support/harness.ts";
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
type Welcome = Extract<CoreMessage, { type: "welcome" }>;

async function paired(owner: Watched, name: string, body: Partial<Extract<RequestBody, { type: "create_ticket" }>>) {
  const { ticket } = await ask(owner, { type: "create_ticket", ...body });
  const d = await device({ ticket, name });
  open.push(d);
  await d.next((m) => m.type === "welcome");
  return d;
}

async function setup() {
  dir = tempDir();
  fake = await startFake(join(dir.path, "core"), {
    remote: { listen: "127.0.0.1:0" },
    remoteLayer: remoteLayer(),
  });
  return fake.client();
}

const welcomeOf = (d: Device) => d.seen.find((m) => m.type === "welcome") as Welcome;
const notesOf = (d: Device) => d.seen.filter((m) => m.type === "note");

test("a note is cleaned of control characters, kept to its lines, and refused past the limit", () => {
  expect(cleanNote("  hi\u0007 there\r\nsecond\tline  \u001b[31m\n\n")).toBe("hi there\nsecondline  [31m");
  expect(cleanNote(" \n ")).toBe("");
  expect(NOTE_MAX).toBe(2000);
});

test("notes are closed to guests and to a device that may not approve, and open to the owner's phone", async () => {
  const owner = await setup();
  expect(OWN_RULES.set_note).toBe("closed");
  expect(OWN_RULES.list_notes).toBe("closed");
  const guest = await paired(owner, "ann", { worker: true });
  const tablet = await paired(owner, "tablet", { approver: false });
  for (const d of [guest, tablet]) {
    expect(await code(ask(d, { type: "set_note", text: "mine now" }))).toBe(d === guest ? "forbidden" : "local_only");
    expect(await code(ask(d, { type: "list_notes" }))).toBe(d === guest ? "forbidden" : "local_only");
  }
  const phone = await paired(owner, "phone", { approver: true });
  expect(await ask(phone, { type: "list_notes" })).toEqual({ type: "notes", devices: {} });
  expect(await code(ask(owner, { type: "set_note", text: "x".repeat(NOTE_MAX + 1) }))).toBe("bad_request");
  expect(await code(ask(owner, { type: "set_note", device: "../../etc", text: "x" }))).toBe("bad_request");
  expect(await ask(owner, { type: "list_notes" })).toEqual({ type: "notes", devices: {} });
});

test("each guest reads its own note, else the general one, a device of full access reads none, and a change is pushed only to whom it concerns", async () => {
  const owner = await setup();
  await ask(owner, { type: "set_note", text: "Hello guests\nUse the scratch folder." });
  const ann = await paired(owner, "ann", { worker: true });
  const bob = await paired(owner, "bob", { worker: true });
  const mine = await paired(owner, "laptop", { worker: true, reach: "all" });
  const general = welcomeOf(ann).note!;
  expect(general.text).toBe("Hello guests\nUse the scratch folder.");
  expect(welcomeOf(bob).note).toEqual(general);
  expect(welcomeOf(mine).note).toBeUndefined();

  const annId = deviceId(ann.keyPair.publicKey);
  await ask(owner, { type: "set_note", device: annId, text: "Ann: only the app folder." });
  const own = (await ann.next((m) => m.type === "note")) as Extract<CoreMessage, { type: "note" }>;
  expect(own.note?.text).toBe("Ann: only the app folder.");
  expect(own.note?.version).not.toBe(general.version);
  expect(await ask(owner, { type: "list_notes" })).toEqual({
    type: "notes",
    general: "Hello guests\nUse the scratch folder.",
    devices: { [annId]: "Ann: only the app folder." },
  });
  const file = JSON.parse(readFileSync(join(fake!.data, "notes.json"), "utf8"));
  expect(file.devices[annId]).toBe("Ann: only the app folder.");

  await ask(owner, { type: "set_note", text: "Changed for all" });
  const changed = (await bob.next((m) => m.type === "note")) as Extract<CoreMessage, { type: "note" }>;
  expect(changed.note?.text).toBe("Changed for all");
  await ask(owner, { type: "list_sessions" });
  expect(notesOf(ann)).toHaveLength(1);
  expect(notesOf(mine)).toHaveLength(0);

  await ask(owner, { type: "set_note", device: annId, text: "" });
  const back = (await ann.next((m) => m.type === "note" && m.note?.text === "Changed for all")) as Extract<
    CoreMessage,
    { type: "note" }
  >;
  expect(back.note?.version).toBe(changed.note?.version);
  await ask(owner, { type: "set_note", text: "  " });
  expect(await bob.next((m) => m.type === "note" && m.note === undefined)).toEqual({ type: "note" });
  expect(await ask(owner, { type: "list_notes" })).toEqual({ type: "notes", devices: {} });
});
