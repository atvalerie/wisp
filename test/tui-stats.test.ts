import { expect, test } from "bun:test";
import type { Connection } from "../src/client/connection.ts";
import { count, length, type Stats, statsText } from "../src/client/stats.ts";
import { WISP_COMMANDS } from "../src/tui/slash.ts";
import type { Effect } from "../src/tui/state.ts";
import { openStats, statsRequest } from "../src/tui/stats.ts";
import { shot, testState } from "./support/tui.ts";
import { fakeBackend, press, send, sessionState } from "./support/tui-pickers.ts";

const STATS: Stats = {
  people: [
    {
      who: "you",
      you: true,
      turns: 40,
      tokens: { input: 1_234_000, output: 40_000, cacheRead: 30_000_000 },
      peakDay: 310_000,
      longestTurnMs: (3 * 60 + 12) * 60_000,
      streak: 4,
      longestStreak: 9,
    },
    {
      who: "guest 1",
      turns: 3,
      tokens: { input: 870, output: 12, cacheRead: 0 },
      peakDay: 870,
      longestTurnMs: 45_000,
      streak: 0,
      longestStreak: 1,
    },
  ],
  accounts: [
    {
      profile: "work",
      windows: [
        {
          name: "five_hour",
          since: 0,
          usedPercent: 62,
          spans: 7,
          people: [
            { who: "you", you: true, tokens: { input: 340_000, output: 2000, cacheRead: 3_000_000 }, used: 41.3 },
            { who: "guest 1", tokens: { input: 870, output: 12, cacheRead: 0 }, used: 12.04, allowance: 20 },
          ],
        },
        { name: "seven_day", since: 0, spans: 0, people: [] },
      ],
    },
  ],
};

test("numbers are compact", () => {
  expect([count(87), count(1234), count(340_000), count(1_234_000), count(2_500_000_000)]).toEqual([
    "87",
    "1.2k",
    "340k",
    "1.2M",
    "2.5B",
  ]);
  expect([length(45_000), length(12 * 60_000), length(3 * 3_600_000), length(192 * 60_000)]).toEqual([
    "45s",
    "12m",
    "3h",
    "3h 12m",
  ]);
});

test("/stats asks the core and lists people, then each window with its estimated shares", async () => {
  expect(WISP_COMMANDS.some((c) => c.name === "/stats")).toBe(true);
  const state = testState(140, 24);
  state.profiles = [{ id: "work", label: "work", available: true }];
  const effects: Effect[] = [];
  openStats(state, effects);
  expect(effects).toEqual([{ kind: "stats" }]);
  expect(shot(state).text).toContain("loading");
  const c = { request: async () => ({ type: "stats", ...STATS }) } as unknown as Connection;
  await statsRequest(state, c, () => {});
  const text = shot(state).text;
  expect(text).toContain("in 1.2M   out 40k   cache 30M   peak 310k/day   longest 3h 12m   streak 4d   best 9d");
  expect(text).toContain("work   5 hours   62% used   7 spans");
  expect(text).toContain("in 340k   out 2k   cache 3M   ~41.3%");
  expect(text).toContain("in 870   out 12   cache 0   ~12% of 20%");
  expect(text).not.toContain("$");
  expect(text).not.toContain("7 days");
});

test("wisp stats prints the same words", () => {
  const text = statsText(STATS, (id) => id);
  expect(text).toBe(
    [
      "you       in 1.2M   out 40k   cache 30M   peak 310k/day   longest 3h 12m   streak 4d   best 9d",
      "guest 1   in 870   out 12   cache 0   peak 870/day   longest 45s   streak 0d   best 1d",
      "",
      "work   5 hours   62% used   7 spans",
      "  you       ~41.3%   in 340k   out 2k   cache 3M",
      "  guest 1   ~12% of 20%   in 870   out 12   cache 0",
      "",
    ].join("\n"),
  );
  expect(text).not.toContain("$");
  expect(statsText({ people: [], accounts: [] }, (id) => id)).toBe("no turns yet\n");
});

test("at the core's machine, l on a person's row opens that device's limits", async () => {
  const state = sessionState(140, 24);
  const { backend } = fakeBackend(state);
  state.local = true;
  const BO = "b".repeat(24);
  const stats: Stats = { people: [STATS.people[0]!, { ...STATS.people[1]!, who: "bo", device: BO }], accounts: [] };
  const c = { request: async () => ({ type: "stats", ...stats }) } as unknown as Connection;
  openStats(state, []);
  await statsRequest(state, c, () => {});
  expect(shot(state).text).not.toContain("l - limits");
  await send(state, backend, press("down"));
  expect(shot(state).text).toContain("l - limits");
  const effects = await send(state, backend, press("l"));
  expect(effects).toContainEqual({ kind: "device", request: { type: "list_devices" } });
  expect(state.panel).toBeUndefined();
  expect(state.devicesView?.limits).toEqual({ device: BO, name: "bo", selected: 0 });
  expect(shot(state).text).toContain("Limits for bo");
});

test("away from the core's machine, l on a person's row does nothing", async () => {
  const state = sessionState(140, 24);
  const { backend } = fakeBackend(state);
  state.local = false;
  state.owner = false;
  const stats: Stats = { people: [STATS.people[0]!, { ...STATS.people[1]!, who: "bo" }], accounts: [] };
  const c = { request: async () => ({ type: "stats", ...stats }) } as unknown as Connection;
  openStats(state, []);
  await statsRequest(state, c, () => {});
  await send(state, backend, press("down"));
  expect(shot(state).text).not.toContain("l - limits");
  await send(state, backend, press("l"));
  expect(state.devicesView).toBeUndefined();
});

test("a limited device's own allowance comes first, with when each window frees up", async () => {
  const state = testState(140, 24);
  state.profiles = [{ id: "work", label: "work", available: true }];
  state.now = 1_800_000_000_000;
  state.standing = {
    work: [
      { name: "five_hour", allowance: 20, used: 12, resetsAt: state.now + 3_600_000, reserve: 80 },
      { name: "seven_day", allowance: 10, used: 3 },
    ],
  };
  openStats(state, []);
  const c = { request: async () => ({ type: "stats", ...STATS }) } as unknown as Connection;
  await statsRequest(state, c, () => {});
  const text = shot(state).text;
  expect(text).toContain("your allowance");
  expect(text).toContain("5 hours");
  expect(text).toContain("~12% of 20%");
  expect(text).toContain("~3% of 10%");
  expect(text).toContain("resets");
});
