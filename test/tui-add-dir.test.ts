import { expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { offerArrived } from "../src/tui/file-offers.ts";
import { sendPrompt } from "../src/tui/send.ts";
import type { Effect, State } from "../src/tui/state.ts";
import { Lent } from "../src/worker/lent.ts";
import { realRoot } from "../src/worker/paths.ts";
import { tempDir } from "./support/harness.ts";
import { feed, shot } from "./support/tui.ts";
import { sessionState } from "./support/tui-pickers.ts";

function typed(state: State, text: string): Effect[] {
  state.editor = { ...state.editor, text, cursor: text.length };
  const effects: Effect[] = [];
  sendPrompt(state, undefined, () => {}, effects);
  return effects;
}

test("/add-dir on the core's machine asks the core, and lists the folders when given none", () => {
  const state = sessionState();
  state.local = true;
  expect(typed(state, "/add-dir /srv/docs")).toEqual([
    { kind: "configure", change: { addFolder: "/srv/docs" }, label: "folder added: /srv/docs" },
  ]);
  expect(typed(state, "/remove-dir /srv/docs")).toEqual([
    { kind: "configure", change: { removeFolder: "/srv/docs" }, label: "folder taken back: /srv/docs" },
  ]);
  feed(state, "s1", [{ type: "agent_folders", agent: "a1", folders: ["/srv/docs", "/srv/data"] }]);
  expect(typed(state, "/add-dir")).toEqual([]);
  expect(state.notice?.text).toBe("/srv/docs   /srv/data");
  state.local = false;
  state.owner = false;
  expect(typed(state, "/add-dir /srv/docs")).toEqual([]);
  expect(state.notice?.text).toBe("folders are added from your own devices");
});

test("/add-dir in a session on another computer lends a folder only from that computer's own screen", () => {
  using dir = tempDir();
  mkdirSync(join(dir.path, "proj"));
  mkdirSync(join(dir.path, "docs"));
  const state = sessionState();
  feed(state, "s1", [
    { type: "session_created", cwd: "/w", title: "", worker: { name: "nook", os: "linux", device: "d1" } },
  ]);
  expect(typed(state, "/add-dir ../docs")).toEqual([]);
  expect(state.notice?.text).toBe("only the person at nook adds its folders");
  state.device = { id: "d1", name: "nook" } as State["device"];
  state.workers = [{ name: "nook", os: "linux", root: "/w", device: "d1" }];
  const lent = new Lent(realRoot(join(dir.path, "proj")));
  state.lending = { root: lent.root, lent };
  typed(state, "/add-dir ../docs");
  expect(lent.added).toEqual([realRoot(join(dir.path, "docs"))]);
  expect(state.notice?.text).toBe(`lent too: ${realRoot(join(dir.path, "docs"))}`);
});

test("a fetch of a file here shows its path and asks allow or refuse", () => {
  const state = sessionState();
  offerArrived(
    state,
    { type: "file_request", transfer: "t1", from: "nook", path: "~/build.zip", expiresAt: Date.now() + 60_000 },
    () => {},
    () => {},
  );
  expect(shot(state).text).toContain("nook asks for ~/build.zip   y - allow   n - refuse");
});
