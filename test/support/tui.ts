import type { Update } from "../../src/client/connection.ts";
import type { EventBody, SessionInfo } from "../../src/protocol.ts";
import { resolve } from "../../src/tui/settings.ts";
import { applyUpdate, initialState, type State } from "../../src/tui/state.ts";
import { frame } from "../../src/tui/views/frame.ts";

export const HOME = "/home/ada";
export const NOW = 1_800_000_000_000;

/** The prompt without padding or a rule under it, so tests about anything else keep their rows. */
export const COMPACT = { promptPadding: 0, promptRule: false };

/** Settings over the compact prompt: `layout` keys given win. */
export function testSettings(overrides: Record<string, unknown> = {}) {
  return resolve({ ...overrides, layout: { ...COMPACT, ...((overrides.layout as object) ?? {}) } }).settings;
}

export function testState(width = 110, height = 32, overrides: Record<string, unknown> = {}): State {
  const state = initialState(testSettings(overrides), { width, height }, `${HOME}/Projects/wisp`, HOME);
  state.me = "ada";
  state.now = NOW;
  state.connection = { state: "connected" };
  return state;
}

export function session(
  id: string,
  cwd: string,
  title: string,
  createdAt: number,
  state: "idle" | "working" | "ready" | "failed" = "idle",
  waiting = false,
): SessionInfo {
  return {
    id,
    cwd,
    title,
    createdAt,
    updatedAt: createdAt,
    agents: [{ agent: "a1", backend: "claude", state, waiting }],
  };
}

/** Feeds events (and deltas) to one session, numbering them. */
export function feed(
  state: State,
  id: string,
  bodies: (EventBody | Omit<Extract<Update, { type: "delta" }>, "session" | "type">)[],
) {
  for (const body of bodies) {
    if ("kind" in body && !("type" in body)) {
      applyUpdate(state, id, { type: "delta", session: id, ...body });
      continue;
    }
    const seq = (state.views.get(id)?.lastSeq ?? -1) + 1;
    const by =
      (body as EventBody).type === "prompt" || (body as EventBody).type === "prompt_taken"
        ? { kind: "user" as const, name: "ada" }
        : { kind: "agent" as const, agent: "a1" };
    applyUpdate(state, id, { type: "event", session: id, event: { seq, at: NOW, by, ...(body as EventBody) } });
  }
}

export function opened(state: State, info: SessionInfo, model = "claude-opus-4-5"): void {
  state.sessions.push(info);
  state.open = info.id;
  feed(state, info.id, [
    { type: "session_created", cwd: info.cwd, title: info.title },
    { type: "agent_added", agent: "a1", backend: "claude" },
    { type: "agent_model", agent: "a1", model },
  ]);
}

/** A frame as text and roles, for snapshots and assertions. */
export function shot(state: State) {
  const { grid } = frame(state);
  return { grid, text: grid.text(), roles: grid.roles().join("\n"), line: (n: number) => grid.rows()[n]!.trimEnd() };
}
