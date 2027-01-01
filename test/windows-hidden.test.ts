import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

// The core runs with no console on Windows, so a console program it starts without `windowsHide`
// opens a window of its own, one per git call before every prompt (kb/windows-hidden.md).
const SHOWN: Record<string, string> = {
  "src/tui/app.ts:inherit": "sign-in runs in the person's own terminal",
  "src/tray/main.ts": "the tray starts a terminal or the browser, meant to be seen",
};

test("every program wisp starts hides its window, but those meant to be seen", () => {
  const missing: string[] = [];
  for (const file of new Bun.Glob("src/**/*.ts").scanSync()) {
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(/Bun\.spawn(?:Sync)?\(|(?<![.\w])spawn\(file/g)) {
      const call = text.slice(m.index, text.indexOf(";", m.index));
      if (call.includes("windowsHide: true")) continue;
      if (SHOWN[file]) continue;
      if (SHOWN[`${file}:inherit`] && call.includes('"inherit"')) continue;
      missing.push(`${file}:${text.slice(0, m.index).split("\n").length}`);
    }
  }
  expect(missing).toEqual([]);
});
