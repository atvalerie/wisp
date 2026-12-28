import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { Transcript } from "../src/client/transcript.ts";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let fake: FakeCore | undefined;
afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
});

test("a subagent model is logged, reaches the client, and is applied again after a restart", async () => {
  using dir = tempDir();
  fake = await startFake(join(dir.path, "core"));
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "configure_agent", session: session.id, subagentModel: "fake-2" });
  await c.request({ type: "attach", session: session.id, from: 0 });
  const end = Date.now() + 2000;
  const logged = () => c.events().find((e) => e.type === "agent_subagent_model");
  while (!logged() && Date.now() < end) await Bun.sleep(5);
  expect(logged()).toMatchObject({ agent: "a1", model: "fake-2" });
  const t = new Transcript();
  for (const event of c.events()) t.apply({ type: "event", session: session.id, event });
  expect(t.agents.a1?.subagentModel).toBe("fake-2");

  await fake.core.stop();
  fake = await startFake(join(dir.path, "core"));
  const again = await fake.client();
  await again.request({ type: "agent_options", session: session.id });
  expect(fake.factory.drivers.at(-1)!.ctx.chosen.subagentModel).toBe("fake-2");
  await again.request({ type: "configure_agent", session: session.id, subagentModel: null });
  expect(fake.factory.drivers.at(-1)!.configured.at(-1)).toEqual({ subagentModel: null });
});
