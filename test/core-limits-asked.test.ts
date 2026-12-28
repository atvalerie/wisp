import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { connect } from "../src/client/connection.ts";
import { limitsCommand, limitsJson, limitsText } from "../src/client/limits-cli.ts";
import { limitsEveryProblem } from "../src/core/config.ts";
import { editProblem } from "../src/core/config-check.ts";
import type { UsageAnswer } from "../src/core/driver.ts";
import type { CoreInfo, CoreMessage, LimitWindow } from "../src/protocol.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let dir: ReturnType<typeof tempDir> | undefined;
let fake: FakeCore | undefined;
afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
  dir?.[Symbol.dispose]();
});

const WINDOWS: LimitWindow[] = [{ name: "five_hour", usedPercent: 42, resetsAt: Date.now() + 3 * 3_600_000 }];
async function until(check: () => boolean, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error("timed out");
    await Bun.sleep(10);
  }
}
const failing = (p: Promise<unknown>) =>
  p.then(
    () => new Error("it was not refused"),
    (e: unknown) => e,
  );

async function core(usage: () => Promise<UsageAnswer>) {
  dir = tempDir();
  const asked: string[] = [];
  fake = await startFake(join(dir.path, "core"), {
    profiles: [{ id: "default" }, { id: "work", dir: dir.path, label: "Work ann@example.org" }],
    usage: (profile) => {
      asked.push(profile.id);
      return usage();
    },
  });
  return { asked, c: await fake.client() };
}

test("refresh_limits answers at once, the result comes as limits with when it was learned, and asks are spaced", async () => {
  const { asked, c } = await core(async () => ({ windows: WINDOWS }));
  const before = Date.now();
  expect(await c.request({ type: "refresh_limits", profile: "work" })).toEqual({ type: "refreshing" });
  await until(() => c.statuses.some((s) => s.type === "limits" && s.profile === "work"));
  const sent = c.statuses.find((s) => s.type === "limits" && s.profile === "work") as Extract<
    CoreMessage,
    { type: "limits" }
  >;
  expect(sent).toMatchObject({ backend: "claude", windows: WINDOWS });
  expect(sent.at).toBeGreaterThanOrEqual(before);
  expect(await c.request({ type: "refresh_limits", profile: "work" })).toEqual({ type: "refreshing" });
  expect(await c.request({ type: "refresh_limits" })).toEqual({ type: "refreshing" });
  await Bun.sleep(100);
  expect(asked).toEqual(["work", "default"]);
  expect(await failing(c.request({ type: "refresh_limits", profile: "nobody" }))).toMatchObject({
    code: "bad_request",
  });
  const info = (await c.request({ type: "core_info" })) as CoreInfo;
  expect(info.limits?.find((l) => l.profile === "work")).toEqual({
    backend: "claude",
    profile: "work",
    windows: WINDOWS,
    at: sent.at,
  });
});

test("wisp limits prints each profile, never an email, as lines or as one JSON object", async () => {
  const { c } = await core(async () => ({ windows: WINDOWS }));
  await c.request({ type: "refresh_limits", profile: "work" });
  await until(() => c.statuses.some((s) => s.type === "limits" && s.profile === "work"));
  const cli = await connect(fake!.socket, "wisp limits");
  const json = JSON.parse(await limitsCommand(cli, { json: true, refresh: false }));
  cli.close();
  expect(json).toEqual({
    profiles: [
      { id: "default", label: "acc 1", at: null, windows: [] },
      {
        id: "work",
        label: "Work (an email)",
        at: expect.any(Number),
        windows: [{ name: "five_hour", used: 42, resetsAt: WINDOWS[0]!.resetsAt }],
      },
    ],
  });
  const text = limitsText(json, json.profiles[1].at + 3 * 60_000);
  expect(text).toBe(
    `acc 1   no limits known yet\nWork (an email)   5 hours   42% used   resets in 2 h 57 min   as of 3 min ago\n`,
  );
  expect(text + JSON.stringify(json)).not.toContain("@");
});

test("wisp limits --refresh asks, waits for the new numbers, then prints them", async () => {
  const { asked } = await core(async () => ({ windows: WINDOWS }));
  const cli = await connect(fake!.socket, "wisp limits");
  const out = JSON.parse(await limitsCommand(cli, { json: true, refresh: true, waitMs: 3000 }));
  cli.close();
  expect(asked.sort()).toEqual(["default", "work"]);
  expect(out.profiles.map((p: { windows: unknown[] }) => p.windows.length)).toEqual([1, 1]);
  // Nothing arrives: it gives up after the wait and prints what is known.
  const quiet = {
    request: async (b: { type: string }) =>
      b.type === "core_info" ? { profiles: [{ id: "default", available: true }] } : { type: "refreshing" },
    status: (async function* () {})(),
  };
  const started = Date.now();
  expect(limitsJson((await quiet.request({ type: "core_info" })) as never)).toEqual({
    profiles: [{ id: "default", label: "acc 1", at: null, windows: [] }],
  });
  expect(await limitsCommand(quiet as never, { json: false, refresh: true, waitMs: 200 })).toBe(
    "acc 1   no limits known yet\n",
  );
  expect(Date.now() - started).toBeLessThan(2000);
});

test("[agent] limitsEvery is whole minutes, 0 for off", () => {
  for (const ok of [0, 1, 10, 1440]) expect(limitsEveryProblem(ok)).toBeUndefined();
  for (const bad of [-1, 0.5, "10", 1441, true]) expect(limitsEveryProblem(bad)).toBeString();
  const rights = { local: true, owner: true, allowBypass: false, profiles: ["default"] };
  expect(editProblem({ table: "agent", key: "limitsEvery", value: 5 }, rights)).toBeUndefined();
  expect(editProblem({ table: "agent", key: "limitsEvery", value: -2 }, rights)).toMatchObject({ code: "bad_request" });
  expect(editProblem({ table: "agent", key: "limitsEvery", unset: true }, rights)).toBeUndefined();
});
