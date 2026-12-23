import { expect, test } from "bun:test";
import { handle } from "../src/tui/input.ts";
import { key } from "../src/tui/keys.ts";
import { resolve } from "../src/tui/settings.ts";
import { applySettings } from "../src/tui/state.ts";
import { resetTime, windowLabel } from "../src/tui/views/parts.ts";
import { feed, HOME, NOW, opened, session, shot, testState } from "./support/tui.ts";

const LIMITS = [
  { name: "five_hour", usedPercent: 28, resetsAt: NOW + 2 * 3600_000 },
  { name: "seven_day", usedPercent: 85, resetsAt: NOW + 3 * 86400_000 },
];

function layoutState(overrides: Record<string, unknown>, width = 72, height = 10) {
  const state = testState(width, height, overrides);
  opened(state, session("s1", `${HOME}/Projects/wisp`, "rules", 1));
  return state;
}

for (const [name, overrides] of [
  ["sidebar left, status in the main column", {}],
  ["sidebar left, status across the width", { layout: { statusSpan: "full" } }],
  ["sidebar right, status in the main column", { layout: { sidebar: "right" } }],
  ["sidebar right, status across the width", { layout: { sidebar: "right", statusSpan: "full" } }],
  ["sidebar hidden", { layout: { sidebarShown: false } }],
  ["sidebar hidden, status across the width", { layout: { sidebarShown: false, statusSpan: "full" } }],
] as const)
  test(`rules join: ${name}`, () => {
    const s = shot(layoutState(overrides));
    expect(s.text).toMatchSnapshot();
    expect(s.roles).toMatchSnapshot();
  });

test("the sidebar's rule runs to the last row and meets the prompt rule with a tee", () => {
  const rows = shot(layoutState({})).grid.rows();
  expect(rows.map((r) => r[27])).toEqual(["│", "│", "│", "│", "│", "│", "│", "├", "│", "│"]);
  expect(rows[9]!.slice(0, 27).trim()).toBe("settings           ctrl+,");
  const right = shot(layoutState({ layout: { sidebar: "right" } })).grid.rows();
  expect(right[7]![44]).toBe("┤");
  expect(right[9]![44]).toBe("│");
});

test("with the status across the width, a rule above it closes the sidebar's with ┴", () => {
  const rows = shot(layoutState({ layout: { statusSpan: "full" } })).grid.rows();
  expect(rows[8]).toBe(`${"─".repeat(27)}┴${"─".repeat(44)}`);
  expect(rows[6]![27]).toBe("├");
  expect(rows[9]).toContain("~/Projects/wisp");
  const hidden = shot(layoutState({ layout: { sidebarShown: false, statusSpan: "full" } })).text;
  expect(hidden).toBe(shot(layoutState({ layout: { sidebarShown: false } })).text);
});

test("junction glyphs come from the theme", () => {
  const rows = shot(layoutState({ theme: { glyphs: { teeRight: "+" } } })).grid.rows();
  expect(rows[7]![27]).toBe("+");
});

test("context and limit meters: ten cells coloured by what is left, compact numbers, local reset times", () => {
  const state = layoutState({ layout: { sidebarShown: false } }, 140, 10);
  feed(state, "s1", [{ type: "agent_context", agent: "a1", usedTokens: 20744, windowTokens: 1_000_000 }]);
  state.limits = { claude: LIMITS, other: [{ name: "minute", usedPercent: 1 }] };
  const s = shot(state);
  const status = s.line(9);
  expect(status).toContain("ctx ━━━━━━━━━━ 21k/1M");
  expect(status).toContain(`5h ━━━━━━━━━━ 72% ${resetTime(LIMITS[0]!.resetsAt, NOW)}`);
  expect(status).toContain(`7d ━━━━━━━━━━ 15% ${resetTime(LIMITS[1]!.resetsAt, NOW)}`);
  expect(status).not.toContain("minute");
  expect(s.grid.roleOf("21k/1M")).toBe("success");
  expect(s.grid.roleOf("72%")).toBe("success");
  expect(s.grid.roleOf("15%")).toBe("error");
  const runs = s.grid.roles()[9]!;
  const x = (needle: string) => s.grid.rows()[9]!.indexOf(needle);
  expect(runs).toContain(`meterSpent@${x("5h") + 3} success@${x("5h") + 6}`);
  expect(runs).toContain(`meterSpent@${x("7d") + 3} error@${x("7d") + 11}`);
  expect(s.grid.roleOf("5h")).toBe("textMute");
  expect(resetTime(NOW + 60_000, NOW)).toMatch(/^\d\d:\d\d$/);
  expect(resetTime(NOW + 3 * 86400_000, NOW)).toMatch(/^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d\d:\d\d$/);
  expect(windowLabel("five_hour", state.settings.layout.limitLabels)).toBe("5h");
  expect(windowLabel("seven_day_overage_included", {})).toBe("sevenday");
});

test("a segment with no data shows nothing", () => {
  const status = shot(layoutState({}, 140, 10)).line(9);
  expect(status).not.toContain("ctx");
  expect(status).not.toContain("5h");
  expect(status).not.toContain("$");
});

test("a narrow status line drops whole segments, least important first, as the layout says", () => {
  const state = layoutState({ layout: { sidebarShown: false } }, 72, 10);
  feed(state, "s1", [{ type: "agent_context", agent: "a1", usedTokens: 20744, windowTokens: 1_000_000 }]);
  state.limits = { claude: LIMITS };
  const status = shot(state).line(9);
  expect(status).toContain("ctx");
  expect(status).toContain("5h");
  expect(status).not.toContain("7d");
  expect(status).not.toContain("~/Projects");
  const other = layoutState({ layout: { sidebarShown: false, statusPriority: ["folder", "model"] } }, 72, 10);
  feed(other, "s1", [{ type: "agent_context", agent: "a1", usedTokens: 20744, windowTokens: 1_000_000 }]);
  other.limits = { claude: LIMITS };
  const kept = shot(other).line(9);
  expect(kept).toContain("~/Projects/wisp");
  expect(kept).toContain("opus-4-5");
  for (const line of [status, kept]) expect(line).not.toContain("…");
});

test("a subagent's steps fold away and back, by key and by click", () => {
  const state = layoutState({}, 80, 16);
  feed(state, "s1", [
    { type: "prompt", agent: "a1", text: "go" },
    { type: "tool_call", agent: "a1", call: "t1", name: "Agent", title: "Agent: look", input: {} },
    { type: "tool_call", agent: "a1", call: "t2", name: "Grep", title: "Grep x", input: {}, parent: "t1" },
    { type: "tool_call", agent: "a1", call: "t3", name: "Read", title: "Read y", input: {}, parent: "t1" },
    { type: "tool_result", agent: "a1", call: "t1", ok: true, text: "done" },
  ]);
  expect(shot(state).text).toContain("│ ⠋ Grep x");
  handle(state, { type: "key", key: key("f", { ctrl: true }) });
  const folded = shot(state);
  expect(folded.text).not.toContain("Grep x");
  expect(folded.text).toContain("│ ▶ 2 steps");
  const y = folded.grid.rows().findIndex((r) => r.includes("2 steps"));
  handle(state, { type: "mouse", button: "left", release: false, x: 40, y });
  handle(state, { type: "mouse", button: "left", release: true, x: 40, y });
  expect(shot(state).text).toContain("Grep x");
});

test("the keys overlay scrolls instead of cutting rows off", () => {
  const state = layoutState({}, 60, 12);
  handle(state, { type: "key", key: key("f1") });
  const first = shot(state);
  expect(first.text).toContain("↓ more");
  expect(first.text).not.toContain("copy the image path");
  for (let i = 0; i < 40; i++) handle(state, { type: "key", key: key("pagedown") });
  const last = shot(state).text;
  expect(last).toContain("copy the image path");
  expect(last).not.toContain("↓ more");
  expect(state.help).toBe(true);
  handle(state, { type: "key", key: key("x", { text: "x" }) });
  expect(state.help).toBe(false);
});

test("the wheel over the sidebar scrolls the sidebar, not the transcript", () => {
  const state = layoutState({}, 80, 8);
  for (let i = 2; i < 12; i++) state.sessions.push(session(`x${i}`, `${HOME}/f${i}`, `session ${i}`, 1 - i));
  const before = shot(state).text;
  expect(before).not.toContain("session 6");
  handle(state, { type: "mouse", button: "wheelDown", release: false, x: 3, y: 2 });
  handle(state, { type: "mouse", button: "wheelDown", release: false, x: 3, y: 2 });
  handle(state, { type: "mouse", button: "wheelDown", release: false, x: 3, y: 2 });
  expect(shot(state).text).toContain("session 6");
  expect(state.views.get("s1")!.scroll.follow).toBe(true);
});

test("a reloaded sidebarShown applies at once", () => {
  const state = layoutState({});
  applySettings(state, resolve({ layout: { sidebarShown: false } }).settings);
  expect(state.sidebar).toBe(false);
  expect(shot(state).text).not.toContain("│");
});

test("limit windows: only the listed ones show, with their labels or a short form of the name", () => {
  const three = [...LIMITS, { name: "seven_day_overage_included", usedPercent: 13, resetsAt: LIMITS[1]!.resetsAt }];
  const state = layoutState({ layout: { sidebarShown: false } }, 160, 10);
  state.limits = { claude: three };
  const shown = shot(state);
  expect(shown.line(9)).toMatchSnapshot();
  expect(shown.line(9)).not.toContain("overage");
  expect(shown.line(9)).not.toContain("87%");
  const all = layoutState(
    {
      layout: {
        sidebarShown: false,
        limits: ["five_hour", "seven_day", "seven_day_overage_included"],
        limitLabels: { seven_day_overage_included: "7d+" },
      },
    },
    160,
    10,
  );
  all.limits = { claude: three };
  expect(shot(all).line(9)).toMatchSnapshot();
  expect(shot(all).line(9)).toContain("7d+ ━━━━━━━━━━ 87%");
  expect(shot(all).line(9)).toContain("5h ");
  const unlabelled = layoutState({ layout: { sidebarShown: false, limits: ["seven_day_overage_included"] } }, 160, 10);
  unlabelled.limits = { claude: three };
  expect(shot(unlabelled).line(9)).toContain("sevenday ━━━━━━━━━━ 87%");
});

test("a limited device's bar shows its own allowance instead of the account's, and the account once it nears the reserve", () => {
  const state = layoutState({ layout: { sidebarShown: false } }, 140, 10);
  state.limits = { claude: LIMITS };
  state.standing = {
    default: [
      { name: "five_hour", allowance: 20, used: 12, resetsAt: NOW + 2 * 3600_000, reserve: 90 },
      { name: "seven_day", allowance: 10, used: 3, resetsAt: NOW + 3 * 86400_000, reserve: 90 },
    ],
  };
  const s = shot(state);
  const status = s.line(9);
  expect(status).toContain("yours");
  expect(status).toContain("5h");
  expect(status).toContain("~12% of 20%");
  expect(status).toContain("~3% of 10%");
  // The account's own 28% and 85% are not the guest's business until the reserve is reached.
  expect(status).not.toContain("72%");
  expect(status).not.toContain("15%");
  expect(status).not.toContain("account");
  // 12 of 20 spent leaves 40% of the allowance: a warn meter, six cells empty.
  expect(s.grid.roleOf("~12% of 20%")).toBe("warn");
  expect(s.grid.roles()[9]).toContain(`meterSpent@${s.grid.rows()[9]!.indexOf("5h") + 3} warn@`);

  // The account is at 85% and the reserve at 60: now the bar says so.
  const over = layoutState({ layout: { sidebarShown: false } }, 140, 10);
  over.limits = { claude: LIMITS };
  over.standing = { default: [{ name: "seven_day", allowance: 10, used: 3, resetsAt: NOW, reserve: 60 }] };
  expect(shot(over).line(9)).toContain("account 85% used");
});
