import { expect, test } from "bun:test";
import { fieldView } from "../src/tui/field.ts";
import { handle } from "../src/tui/input.ts";
import { joinLines, joinView } from "../src/tui/join-view.ts";
import { infoArrived } from "../src/tui/settings-screen.ts";
import { shot } from "./support/tui.ts";
import { press, send, typeText } from "./support/tui-pickers.ts";
import { INFO, opened } from "./support/tui-settings.ts";

const shown = (text: string, cursor: number, room: number) => {
  const v = fieldView({ text, cursor }, room, "…");
  return { text: v.spans.map((s) => s.text).join(""), cursor: v.cursor };
};
const ABC = "abcdefghijklmnopqrstuvwxyz";

test("a field shows the text around the cursor, with a mark only on a side where text is hidden", () => {
  expect(shown("hello", 5, 10)).toEqual({ text: "hello", cursor: 5 });
  expect(shown(ABC, 26, 10)).toEqual({ text: "…stuvwxyz", cursor: 9 });
  expect(shown(ABC, 0, 10)).toEqual({ text: "abcdefghi…", cursor: 0 });
  expect(shown(ABC, 13, 10)).toEqual({ text: "…ghijklmn…", cursor: 8 });
  // Wide characters count two cells, and the cursor stays on screen.
  const wide = "日本語のテキストです長い";
  expect(shown(wide, wide.length, 10)).toEqual({ text: "…です長い", cursor: 9 });
  expect(shown(wide, 3, 10)).toEqual({ text: "日本語の…", cursor: 6 });
  for (let at = 0; at <= ABC.length; at++) {
    const v = shown(ABC, at, 7);
    expect(Bun.stringWidth(v.text)).toBeLessThanOrEqual(7);
    expect(v.cursor).toBeLessThan(7);
  }
});

test("a long relay address scrolls in its settings field, and a paste goes into the field", async () => {
  const { state, backend } = await opened(60, 30);
  infoArrived(state, { ...structuredClone(INFO), remote: { listening: false, key: "k3y-made-up", showEmail: false } });
  state.settingsView!.selected = "remote.relay";
  await send(state, backend, press("enter"));
  const long = `relay.example/${"x".repeat(80)}/end`;
  handle(state, { type: "paste", text: long });
  expect(state.settingsView!.input!.editor.text).toBe(`wss://${long}`);
  const s = shot(state);
  const row = s.text.split("\n").find((r) => r.includes("/end"))!;
  expect(row).toContain("…");
  expect(row).not.toContain("wss://");
  expect(s.grid.cursor).toBeDefined();
  await send(state, backend, press("home"));
  await typeText(state, backend, "a");
  const start = shot(state)
    .text.split("\n")
    .find((r) => r.includes("awss://"))!;
  expect(start.trimEnd()).toEndWith("…");
});

test("the invite field takes any length and can be edited in the middle", () => {
  const v = joinView(true, "/tmp");
  v.step = "ticket";
  const ticket = `wisp1:${"A".repeat(200)}`;
  for (const c of ticket) v.editor = { text: v.editor.text + c, cursor: v.editor.cursor + 1 };
  const { lines } = joinLines(v, 40);
  const row = lines.find((l) => l.cursor !== undefined)!;
  const text = row.line.map((s) => s.text).join("");
  expect(Bun.stringWidth(text)).toBeLessThanOrEqual(40);
  expect(text).toContain("…");
  expect(row.cursor!).toBeLessThan(40);
});
