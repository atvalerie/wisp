import { afterEach, expect, test } from "bun:test";
import { join } from "node:path";
import { type FakeCore, startFake, tempDir } from "./support/harness.ts";

let fake: FakeCore | undefined;
afterEach(async () => {
  await fake?.core.stop();
  fake = undefined;
});

test("an agent's background tasks reach the listing, and stop_task stops only one it listed", async () => {
  using dir = tempDir();
  fake = await startFake(join(dir.path, "core"));
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "list_sessions" });
  await c.request({ type: "agent_options", session: session.id });
  const driver = fake.factory.drivers.at(-1)!;
  const stopped: string[] = [];
  driver.stopTask = async (task) => void stopped.push(task);
  driver.ctx.emit({ type: "background", tasks: [{ id: "b1", kind: "local_bash", description: "bun run dev" }] });
  const end = Date.now() + 2000;
  const listed = () =>
    c.statuses.findLast(
      (u) => u.type === "session" && u.session.id === session.id && !!u.session.agents[0]?.background,
    );
  while (!listed() && Date.now() < end) await Bun.sleep(5);
  const got = listed();
  expect(got?.type === "session" && got.session.agents[0]?.background).toEqual([
    { id: "b1", kind: "local_bash", description: "bun run dev" },
  ]);
  await expect(c.request({ type: "stop_task", session: session.id, agent: "a1", task: "nope" })).rejects.toThrow(
    "not running in the background",
  );
  await c.request({ type: "stop_task", session: session.id, agent: "a1", task: "b1" });
  expect(stopped).toEqual(["b1"]);
  driver.ctx.emit({ type: "background", tasks: [] });
  const list = await c.request({ type: "list_sessions" });
  expect(list.sessions.find((s) => s.id === session.id)?.agents[0]?.background).toBeUndefined();
});

test("a workflow's progress rides on its listed task, and goes when the task does", async () => {
  using dir = tempDir();
  fake = await startFake(join(dir.path, "core"));
  const c = await fake.client();
  const { session } = await c.request({ type: "create_session", cwd: dir.path });
  await c.request({ type: "agent_options", session: session.id });
  const driver = fake.factory.drivers.at(-1)!;
  const progress = { phases: ["Gather"], agents: [{ label: "disk", state: "running", phase: 1, tools: 1 }] };
  driver.ctx.emit({ type: "background", tasks: [{ id: "w1", kind: "local_workflow", description: "test-basics" }] });
  driver.ctx.emit({ type: "workflow", task: "w1", progress });
  const listed = async () => (await c.request({ type: "list_sessions" })).sessions.find((s) => s.id === session.id);
  expect((await listed())?.agents[0]?.background).toEqual([
    { id: "w1", kind: "local_workflow", description: "test-basics", workflow: progress },
  ]);
  driver.ctx.emit({ type: "background", tasks: [] });
  driver.ctx.emit({ type: "background", tasks: [{ id: "w1", kind: "local_workflow", description: "test-basics" }] });
  expect((await listed())?.agents[0]?.background?.[0]?.workflow).toBeUndefined();
});
