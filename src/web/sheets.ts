import { accountKind, profileLabel } from "../client/accounts.ts";
import {
  agentDetail,
  BACKGROUND_TITLE,
  backgroundOf,
  taskDetail,
  taskRow,
  workflowRows,
} from "../client/background.ts";
import { changedFiles } from "../client/changes.ts";
import { subagentList } from "../client/subagents.ts";
import { type AgentView, type Item, inner } from "../client/transcript.ts";
import type { AgentOptions, Sheet, WebState } from "./state.ts";

export function agentOf(state: WebState): (Partial<AgentView> & { backend: string }) | undefined {
  const view = state.open ? state.views.get(state.open) : undefined;
  const logged = view?.transcript.agent;
  if (logged) return logged;
  return state.sessions.find((s) => s.id === state.open)?.agents[0];
}

/** A session whose tools run on another computer, which ultracode does not reach. */
export function onWorker(state: WebState): boolean {
  const view = state.open ? state.views.get(state.open) : undefined;
  return !!(view?.transcript.worker ?? state.sessions.find((s) => s.id === state.open)?.worker);
}

/** The subagent model sheet's first row: the agent's own model, which clears the choice. */
export const SAME_MODEL = "same";

/** Accounts are listed by label only. */
export function sheetFor(kind: Sheet["kind"], options: AgentOptions, state: WebState, model?: string): Sheet {
  const a = agentOf(state);
  if (kind === "model")
    return {
      title: "Model",
      kind,
      // As the terminal orders them: the main models, those offered through a program, then older ones.
      options: options.models
        .map((m, i) => ({ m, i, group: m.program ? 1 : m.overflow ? 2 : 0 }))
        .sort((x, y) => x.group - y.group || x.i - y.i)
        .map(({ m }) => ({
          id: m.id,
          label: m.name,
          detail: [m.description, m.badge, m.note].filter(Boolean).join("   "),
          current: m.id === a?.model,
        })),
    };
  if (kind === "effort") {
    const m = options.models.find((o) => o.id === model);
    return {
      title: `Effort for ${m?.name ?? model}`,
      kind,
      model,
      options: [
        ...(m?.efforts ?? []).map((e) => ({ id: e, label: e, current: e === a?.effort })),
        // Not a level: Claude Code's standing workflows, where its own tools run (kb/ultracode.md).
        ...(onWorker(state) || (a && a.backend !== "claude")
          ? []
          : [
              {
                id: "ultracode",
                label: `ultracode ${a?.ultracode ? "on" : "off"}`,
                detail: "agent workflows, uses much more of the plan",
              },
            ]),
      ],
    };
  }
  if (kind === "subagentModel") {
    const own = a?.modelName ?? a?.model;
    return {
      title: "Subagent model",
      kind,
      options: [
        { id: SAME_MODEL, label: "Same as the agent", ...(own ? { detail: own } : {}), current: !a?.subagentModel },
        ...options.models.map((m) => ({ id: m.id, label: m.name, current: m.id === a?.subagentModel })),
      ],
    };
  }
  if (kind === "mode")
    return {
      title: "Mode",
      kind,
      options: options.modes.map((m) => ({
        id: m.id,
        label: m.name,
        detail: m.description,
        current: m.id === a?.mode,
      })),
    };
  return {
    title: "Account",
    kind,
    options: options.profiles.map((p) => ({
      id: p.id,
      label: profileLabel(options.profiles, p.id),
      detail: p.available ? accountKind(p) : p.reason,
      disabled: !p.available,
      current: p.id === a?.profile,
    })),
  };
}

export const subagentsOf = (state: WebState) =>
  subagentList((state.open && state.views.get(state.open)?.transcript.turns) || []);

export function subagentSheet(state: WebState, now = Date.now()): Sheet {
  return {
    title: "Subagents",
    kind: "subagents",
    options: subagentsOf(state).map(({ sub, depth, question }) => {
      const e = sub.ended;
      const said = question
        ? "waiting for you"
        : !e
          ? "working"
          : e.outcome === "completed"
            ? "done"
            : `${e.outcome}${e.message ? `: ${e.message}` : ""}`;
      const time = e?.usage
        ? `${Math.round(e.usage.tokens / 1000)}k tokens   ${Math.round(e.usage.durationMs / 1000)}s`
        : !e && sub.started
          ? `${Math.max(0, Math.round((now - sub.started) / 1000))}s`
          : "";
      return {
        id: sub.id,
        label: `${"\u00a0\u00a0".repeat(depth)}${sub.description || "a subagent"}`,
        detail: [sub.type, said, time].filter(Boolean).join("   "),
        current: !!question,
      };
    }),
  };
}

/** The ids of the subagents around `id`, outermost first, then `id` itself. */
export function subagentPath(state: WebState, id: string): string[] {
  const find = (items: Item[], path: string[]): string[] | undefined => {
    for (const i of items) {
      const here = i.kind === "subagent" ? [...path, i.id] : path;
      if (i.kind === "subagent" && i.id === id) return here;
      const found = find(inner(i), here);
      if (found) return found;
    }
    return undefined;
  };
  return (
    find(
      ((state.open && state.views.get(state.open)?.transcript.turns) || []).flatMap((t) => t.items),
      [],
    ) ?? [id]
  );
}

/** The open session's background tasks: picking one stops it. */
export function backgroundSheet(state: WebState): Sheet {
  return {
    title: BACKGROUND_TITLE,
    kind: "background",
    options: backgroundOf(state.sessions.find((s) => s.id === state.open)).flatMap(({ agent, task }) => [
      { id: taskRow(agent, task.id), label: task.description || task.id, detail: taskDetail(task) },
      // A workflow's agents, under it: shown, never picked.
      ...(task.workflow ? workflowRows(task.workflow) : []).map((r, i) =>
        r.agent
          ? { id: `${task.id} agent ${i}`, label: r.label, detail: agentDetail(r.agent), disabled: true }
          : { id: `${task.id} phase ${i}`, label: r.label, heading: true },
      ),
    ]),
  };
}

/** The changed files as a picker: picking one opens its last call and scrolls to it. */
export function changesSheet(state: WebState): Sheet {
  const view = state.open ? state.views.get(state.open) : undefined;
  return {
    title: "Changes",
    kind: "changes",
    options: changedFiles(view?.transcript.turns ?? []).map((f) => ({
      id: f.call || f.path,
      label: f.path,
      detail: `+${f.added} −${f.removed}`,
    })),
  };
}
