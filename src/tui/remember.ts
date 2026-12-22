import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Event } from "../protocol.ts";
import type { SessionView, State } from "./state.ts";

/** What a person last chose for a session's agent. Never yolo, never ultracode. */
export type Choice = { model?: string; effort?: string; mode?: string };

/** By core key, then by `placeOf`: the computer the session runs on ("" for the core's own), and the agent. */
export type Remembered = Record<string, Record<string, Choice>>;

/** A model and an effort are one agent's own, so each agent's choices are kept apart. */
const placeOf = (worker: string | undefined, backend = "claude") =>
  backend === "claude" ? (worker ?? "") : `${backend}:${worker ?? ""}`;

const KEYS = ["model", "effort", "mode"] as const;
const YOLO = "bypassPermissions";

/**
 * Notes a choice from a live event this person made here. Choosing the `[agent]` default forgets
 * it, so the default applies again. Yolo is passed over, so the mode chosen before it stays.
 */
export function noteChoice(state: State, view: SessionView, e: Event): boolean {
  if (e.type !== "agent_model" && e.type !== "agent_effort" && e.type !== "agent_mode") return false;
  if (e.by.kind !== "user" || e.by.name !== state.me) return false;
  if ((e.by.device?.id ?? "") !== (state.device?.id ?? "") || e.at < state.startedAt) return false;
  let key: (typeof KEYS)[number] = "model";
  let value: string | null = null;
  if (e.type === "agent_model") value = e.model;
  else if (e.type === "agent_effort") [key, value] = ["effort", e.effort];
  else [key, value] = ["mode", e.mode];
  if (key === "mode" && value === YOLO) return false;
  state.remembered[state.at] ??= {};
  const core = state.remembered[state.at]!;
  const backend = view.transcript.agents[e.agent]?.backend;
  const place = placeOf(view.transcript.worker?.name, backend);
  core[place] ??= {};
  const where = core[place]!;
  const defaults = Object.values(state.agentDefaults)[0];
  const fallback = defaults?.backend === (backend ?? "claude") ? defaults[key] : undefined;
  const before = where[key];
  if (value === null || value === fallback) delete where[key];
  else where[key] = value;
  if (before === where[key]) return false;
  state.onRemember?.();
  return true;
}

/**
 * What a new session of the agent `backend` on `worker` starts with: the remembered choices this core still offers.
 * A list not known yet lets the value through, and the core checks it when it is sent.
 */
export function startChoice(state: State, worker: string | undefined, backend?: string): Choice {
  const kept = state.remembered[state.at]?.[placeOf(worker, backend)] ?? {};
  const out: Choice = {};
  const modes = Object.values(state.modes).flat();
  const models = [...state.choices.values()].flatMap((c) => c.models ?? []);
  if (kept.mode && kept.mode !== YOLO && (!modes.length || modes.some((m) => m.id === kept.mode))) out.mode = kept.mode;
  if (kept.model && (!models.length || models.some((m) => m.id === kept.model))) out.model = kept.model;
  if (kept.effort) out.effort = kept.effort;
  return out;
}

/** In the client's own state folder, beside the divider sizes. */
export function rememberPath(): string {
  const base = process.env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  return join(base, "wisp", "choices.json");
}

export function loadRemembered(path = rememberPath()): Remembered {
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Remembered;
    const out: Remembered = {};
    for (const [core, places] of Object.entries(raw ?? {})) {
      for (const [where, choice] of Object.entries(places ?? {})) {
        const kept: Choice = {};
        for (const k of KEYS) if (typeof choice?.[k] === "string" && choice[k]) kept[k] = choice[k];
        if (kept.mode === YOLO) delete kept.mode;
        out[core] ??= {};
        out[core]![where] = kept;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveRemembered(remembered: Remembered, path = rememberPath()) {
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(path, `${JSON.stringify(remembered)}\n`, { mode: 0o600 });
  } catch {
    // A read-only home keeps the choices for this run only.
  }
}
