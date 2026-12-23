import { expect, test } from "bun:test";
import { type DraftPlace, draftPushed, draftSender } from "../src/client/drafts.ts";
import { draftNow } from "../src/tui/drafts.ts";
import { openView, type State } from "../src/tui/state.ts";
import { geometry } from "../src/tui/views/frame.ts";
import { HOME, opened, session, shot, testState } from "./support/tui.ts";

function typing(width = 70): State {
  const state = testState(width, 20, { layout: { sidebarShown: false } });
  opened(state, session("s1", `${HOME}/x`, "x", 1));
  return state;
}

const push = (state: State, key: string, name: string, text: string) => {
  const view = openView(state)!;
  view.drafts = draftPushed(view.drafts, { type: "draft", session: "s1", key, name, text });
};

test("nobody typing shows nothing over the prompt box", () => {
  const state = typing();
  const before = geometry(state);
  expect(before.drafts).toBeUndefined();
  push(state, "k1", "ann", "   ");
  expect(geometry(state).drafts).toBeUndefined();
  expect(geometry(state).pane.height).toBe(before.pane.height);
});

test("the others' drafts sit dim just over the prompt box, the name first and the end of the text kept", () => {
  const state = typing();
  push(state, "k1", "ann", "fix the login");
  push(state, "k2", "bob-laptop", `and then ${"word ".repeat(20)}the end`);
  const g = geometry(state);
  expect(g.drafts!.height).toBe(2);
  expect(g.drafts!.y + g.drafts!.height).toBe(g.promptTop - 1);
  const s = shot(state);
  expect(s.line(g.drafts!.y)).toBe(" ann   fix the login");
  const second = s.line(g.drafts!.y + 1);
  expect(second.startsWith(" bob-laptop   …")).toBe(true);
  expect(second.endsWith("word the end")).toBe(true);
  expect(Bun.stringWidth(second)).toBeLessThanOrEqual(69);
  expect(s.grid.roleOf("fix the login")).toBe("textDim");
});

test("a changed draft keeps its line, a new one goes last, an empty one goes, and three show at most", () => {
  const state = typing();
  push(state, "k1", "ann", "one");
  push(state, "k2", "bob", "two");
  push(state, "k1", "ann", "one more");
  expect(openView(state)!.drafts!.map((d) => d.text)).toEqual(["one more", "two"]);
  push(state, "k3", "cy", "three");
  push(state, "k4", "dee", "four");
  const g = geometry(state);
  expect(g.drafts!.height).toBe(3);
  const s = shot(state);
  expect(s.line(g.drafts!.y)).toBe(" bob   two");
  expect(s.line(g.drafts!.y + 2)).toBe(" dee   four");
  push(state, "k2", "bob", "");
  push(state, "k3", "cy", "");
  push(state, "k4", "dee", "");
  push(state, "k1", "ann", "");
  expect(geometry(state).drafts).toBeUndefined();
});

test("the prompt box's draft is its text, or nothing while it holds a note for guests", () => {
  const state = typing();
  state.connection = { state: "connected" };
  state.editor = { text: "hello", cursor: 5 };
  expect(draftNow(state)).toEqual({ place: { core: "", session: "s1" }, text: "hello" });
  state.noteEdit = { saved: state.editor };
  expect(draftNow(state).text).toBe("");
  state.noteEdit = undefined;
  state.connection = { state: "lost" };
  expect(draftNow(state).place).toBeUndefined();
});

test("a draft goes at once, then at most once a window while typed, at once when emptied, and ends on leaving", async () => {
  const sent: [string, string][] = [];
  const drafts = draftSender((place, text) => sent.push([place.session, text]), 40);
  const s1: DraftPlace = { core: "", session: "s1" };
  drafts.typed(s1, "h");
  drafts.typed(s1, "he");
  drafts.typed(s1, "hel");
  expect(sent).toEqual([["s1", "h"]]);
  await Bun.sleep(60);
  expect(sent).toEqual([
    ["s1", "h"],
    ["s1", "hel"],
  ]);
  drafts.typed(s1, "hell");
  drafts.typed(s1, "");
  expect(sent.at(-1)).toEqual(["s1", ""]);
  await Bun.sleep(60);
  expect(sent.length).toBe(3);
  // Empty to empty sends nothing, and moving sessions ends the draft left.
  drafts.typed(s1, "");
  drafts.typed(s1, "a");
  drafts.typed({ core: "", session: "s2" }, "a");
  expect(sent.slice(3)).toEqual([
    ["s1", "a"],
    ["s1", ""],
    ["s2", "a"],
  ]);
  drafts.typed(undefined, "a");
  expect(sent.at(-1)).toEqual(["s2", ""]);
});
