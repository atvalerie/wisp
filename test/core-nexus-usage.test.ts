import { expect, test } from "bun:test";
import { forgetNexusUsage, type NexusUsageDeps, nexusUsage } from "../src/core/nexus-usage.ts";

const USER = "accounts/acc/users/u1";

function fake(keys: string[]) {
  const seen: string[] = [];
  let given = 0;
  const deps: NexusUsageDeps = {
    key: async () => keys[given++] ?? "none",
    fetch: async (url, init) => {
      const key = init.headers.Authorization;
      seen.push(`${key} ${url.replace("https://api.fireworks.ai", "")}`);
      if (key !== "Bearer good") return new Response(null, { status: 401 });
      if (url.endsWith("/verifyApiKey")) {
        return new Response(null, {
          headers: { "x-fireworks-account-id": "acc", "x-fireworks-developer-email": "ann@example.org" },
        });
      }
      if (url.includes("/users?")) return Response.json({ users: [{ name: USER }] });
      return Response.json({
        monthly: { endTime: "2027-01-02T00:00:00Z", usedPercent: 0.58 },
        rollingWindow: { endTime: "2026-12-25T23:48:09Z", usedPercent: 12.34 },
      });
    },
  };
  return { deps, seen };
}

test("the pass and its 5-hour window come from Fireworks, the user found once", async () => {
  forgetNexusUsage("h1");
  const { deps, seen } = fake(["good"]);
  const windows = [
    { name: "five_hour", usedPercent: 12.34, resetsAt: Date.parse("2026-12-25T23:48:09Z") },
    { name: "pass", usedPercent: 0.58, resetsAt: Date.parse("2027-01-02T00:00:00Z") },
  ];
  expect(await nexusUsage("h1", deps)).toEqual(windows);
  expect(await nexusUsage("h1", deps)).toEqual(windows);
  expect(seen.filter((s) => s.includes("/users?"))).toHaveLength(1);
  expect(seen.filter((s) => s.includes(`${USER}/nexusPlanUsage`))).toHaveLength(2);
});

test("a refused key is asked of Nexus again, once", async () => {
  forgetNexusUsage("h2");
  const { deps } = fake(["old", "good"]);
  expect(await nexusUsage("h2", deps)).toHaveLength(2);
  forgetNexusUsage("h2");
  const stale = fake(["old", "older"]);
  await expect(nexusUsage("h2", stale.deps)).rejects.toThrow("refused");
});
