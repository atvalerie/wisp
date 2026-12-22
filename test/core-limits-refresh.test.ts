import { expect, test } from "bun:test";
import type { UsageAnswer } from "../src/core/driver.ts";
import { type Clock, limitsRefresher } from "../src/core/limits-refresh.ts";

/** A clock that moves only when told: `advance` runs what falls due, in order, and lets asks settle. */
function manualClock() {
  let now = 1_000_000;
  let timers: { at: number; f: () => void; live: boolean }[] = [];
  const clock: Clock = {
    now: () => now,
    later(f, ms) {
      const t = { at: now + ms, f, live: true };
      timers.push(t);
      return {
        cancel: () => {
          t.live = false;
        },
      };
    },
  };
  async function advance(ms: number) {
    const end = now + ms;
    for (;;) {
      const due = timers.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      due.live = false;
      now = due.at;
      due.f();
      await settle();
    }
    now = end;
    timers = timers.filter((t) => t.live);
    await settle();
  }
  return { clock, advance };
}
const settle = async () => {
  for (let i = 0; i < 20; i++) await Promise.resolve();
};

function setup(
  o: { every?: number; profiles?: string[]; signedOut?: string[]; answer?: (id: string) => Promise<UsageAnswer> } = {},
) {
  const { clock, advance } = manualClock();
  const asked: string[] = [];
  const learned: string[] = [];
  const notes: string[] = [];
  let at = 0;
  let most = 0;
  const state = { every: o.every ?? 10 };
  const r = limitsRefresher({
    profiles: () => (o.profiles ?? ["default", "work"]).map((id) => ({ id })),
    needsLogin: (id) => (o.signedOut ?? []).includes(id),
    everyMinutes: () => state.every,
    async ask(p) {
      asked.push(p.id);
      most = Math.max(most, ++at);
      try {
        return await (o.answer?.(p.id) ?? Promise.resolve({ windows: [{ name: "five_hour", usedPercent: 1 }] }));
      } finally {
        at--;
      }
    },
    learned: (id, _w, when) => void learned.push(`${id}@${when}`),
    note: (line) => void notes.push(line),
    clock,
  });
  return { r, advance, asked, learned, notes, state, most: () => most, now: clock.now };
}

test("once shortly after start, then every limitsEvery minutes, one profile at a time", async () => {
  const s = setup();
  await s.advance(4_000);
  expect(s.asked).toEqual([]);
  await s.advance(1_000);
  expect(s.asked).toEqual(["default", "work"]);
  expect(s.learned).toHaveLength(2);
  await s.advance(9 * 60_000);
  expect(s.asked).toHaveLength(2);
  await s.advance(60_000);
  expect(s.asked).toEqual(["default", "work", "default", "work"]);
  expect(s.most()).toBe(1);
  s.r.stop();
  await s.advance(60 * 60_000);
  expect(s.asked).toHaveLength(4);
});

test("0 turns it off until it is set again, and a profile that needs a sign-in is never asked", async () => {
  const s = setup({ every: 0, signedOut: ["work"] });
  await s.advance(30 * 60_000);
  expect(s.asked).toEqual([]);
  s.state.every = 5;
  await s.advance(60_000);
  expect(s.asked).toEqual(["default"]);
  expect(s.r.request("work")).toBe(true);
  await s.advance(1);
  expect(s.asked).toEqual(["default"]);
});

test("never two at once, even when asks are slow and a client asks meanwhile", async () => {
  const waiting: (() => void)[] = [];
  const s = setup({ answer: () => new Promise((done) => waiting.push(() => done({ nothing: true }))) });
  await s.advance(5_000);
  s.r.request();
  await s.advance(1);
  expect(s.asked).toEqual(["default"]);
  expect(s.r.busy).toBe(true);
  waiting.shift()!();
  await s.advance(1);
  expect(s.asked).toEqual(["default", "work"]);
  waiting.shift()!();
  await s.advance(1);
  expect(s.most()).toBe(1);
  expect(s.learned).toEqual([]);
});

test("a failure streak is logged once per profile, and again after a success", async () => {
  let fail = true;
  const s = setup({
    profiles: ["work"],
    every: 1,
    answer: async () => (fail ? Promise.reject(new Error("token for ann@example.org")) : { nothing: true }),
  });
  await s.advance(5_000 + 3 * 60_000);
  expect(s.asked).toHaveLength(4);
  expect(s.notes).toEqual(["limits: the usage limits of work could not be read"]);
  fail = false;
  await s.advance(60_000);
  fail = true;
  await s.advance(60_000);
  expect(s.notes).toHaveLength(2);
  expect(s.notes.join()).not.toContain("@");
});

test("a turn's fresh report skips the scheduled ask, requests are spaced 30 s, and a missing call stops asking", async () => {
  const s = setup();
  s.r.reported("work");
  await s.advance(5_000);
  expect(s.asked).toEqual(["default"]);
  s.r.request("default");
  await s.advance(10_000);
  expect(s.asked).toEqual(["default"]);
  s.r.request("default");
  s.r.request("work");
  await s.advance(25_000);
  expect(s.asked).toEqual(["default", "work"]);
  expect(s.r.request("nobody")).toBe(false);

  const old = setup({ answer: async () => ({ unsupported: true }) });
  await old.advance(5_000);
  await old.advance(60 * 60_000);
  old.r.request();
  await old.advance(1);
  expect(old.asked).toEqual(["default"]);
  expect(old.notes).toEqual([
    "limits: this Claude Code cannot be asked for its usage limits, they are shown from turns only",
  ]);
});
