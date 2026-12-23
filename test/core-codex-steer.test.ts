import { expect, test } from "bun:test";
import { codexDriver } from "../src/core/codex.ts";
import { fakeCodex, heard, until } from "./support/codex.ts";
import { tempDir } from "./support/harness.ts";

process.env.WISP_SYSTEMD = "off";

function setup(dir: string, answers = {}) {
  const codex = fakeCodex({ "turn/steer": (p) => ({ turnId: p.expectedTurnId }), ...answers });
  const h = heard(dir);
  const driver = codexDriver(h.ctx, { keepApiKey: false, start: codex.start });
  const begin = async () => {
    driver.prompt("go");
    await until(() => codex.count("turn/start") > 0);
    codex.started();
  };
  return { codex, driver, begin, ...h };
}

test("a prompt given to Codex's running turn goes by turn/steer, and is taken when its userMessage comes", async () => {
  using dir = tempDir();
  const s = setup(dir.path);
  expect(s.driver.steer!("q0", "too soon")).toBe(false);
  await s.begin();
  expect(s.driver.steer!("q1", "also tests")).toBe(true);
  const sent = await until(() => s.codex.last("turn/steer"));
  expect(sent).toMatchObject({
    threadId: "t1",
    expectedTurnId: "turn1",
    input: [{ type: "text", text: "also tests", text_elements: [] }],
  });
  s.codex.item({ id: "u1", type: "userMessage", clientId: sent.clientUserMessageId, content: [] });
  expect(s.all("steered")).toEqual([{ type: "steered", queued: "q1" }]);
  s.codex.done();
  await until(() => s.all("turn_ended")[0]);
  expect(s.all("unsteered")).toEqual([]);
  await s.driver.stop();
});

test("a steer Codex refuses, or one it never took by the turn's end, waits for the end again", async () => {
  using dir = tempDir();
  const s = setup(dir.path, {
    "turn/steer": (p: { input: { text: string }[] }) => {
      if (p.input[0]!.text === "refused") throw new Error("activeTurnNotSteerable");
      return { turnId: "turn1" };
    },
  });
  await s.begin();
  s.driver.steer!("q1", "refused");
  await until(() => s.all("unsteered")[0]);
  expect(s.all("unsteered")).toEqual([{ type: "unsteered", queued: "q1" }]);
  s.driver.steer!("q2", "late");
  await until(() => s.codex.count("turn/steer") === 2);
  s.codex.done();
  await until(() => s.all("turn_ended")[0]);
  expect(s.all("unsteered").map((o) => o.queued)).toEqual(["q1", "q2"]);
  const types = s.out.map((o) => o.type);
  expect(types.lastIndexOf("unsteered")).toBeLessThan(types.indexOf("turn_ended"));
  await s.driver.stop();
});
