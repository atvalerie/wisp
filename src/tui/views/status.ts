import { points } from "../../client/stats.ts";
import type { AgentView } from "../../client/transcript.ts";
import { runningSubagents } from "../../client/transcript.ts";
import type { LimitWindow, StandingWindow } from "../../protocol.ts";
import { profileLabel } from "../accounts.ts";
import { backgroundTasks } from "../background.ts";
import { changeTotals } from "../changes.ts";
import type { Segment } from "../defaults.ts";
import type { Line, Span } from "../grid.ts";
import { overviewRows } from "../overview.ts";
import { isOwn } from "../reach.ts";
import { markOf, modesOf, openAgent, openQuestion, openView, running, type State } from "../state.ts";
import { sessionWorker } from "../workers.ts";
import { sidebarWidth } from "./frame.ts";
import {
  cost,
  folderName,
  home,
  joined,
  leftPercent,
  meter,
  modelRole,
  pill,
  readableModel,
  resetTime,
  spinner,
  tokens,
  windowLabel,
} from "./parts.ts";
import { USAGE_SEGMENTS, usageShown } from "./sidebar-foot.ts";

/**
 * The row under the prompt box. When the segments do not fit, whole groups go, least important first.
 * The folder's turn comes twice: first it shortens to its name, then it goes.
 */
export function statusLine(state: State, width: number): Line {
  return statusLayout(state, width).line;
}

/** The status line and the columns each segment ended up in, for clicks on it. */
export function statusLayout(
  state: State,
  width: number,
): { line: Line; at: { segment: Segment; from: number; to: number }[] } {
  const moved = usageMoved(state);
  const shown = state.settings.layout.status.filter(
    (s) => !moved || !(USAGE_SEGMENTS as readonly string[]).includes(s),
  );
  const parts = shown.map((segment) => ({
    segment,
    groups: focused(state, segment, segmentGroups(state, segment)),
  }));
  const priority = state.settings.layout.statusPriority;
  const rank = (s: Segment) => (priority.includes(s) ? priority.indexOf(s) : priority.length);
  const cells = (groups: Span[][]) =>
    Bun.stringWidth(
      joined(groups)
        .map((s) => s.text)
        .join(""),
    );
  const size = () => cells(parts.flatMap((p) => p.groups));
  let short = false;
  while (size() > width) {
    const victim = parts.filter((p) => p.groups.length).sort((a, b) => rank(b.segment) - rank(a.segment))[0];
    if (!victim) break;
    if (victim.segment === "folder" && !short) {
      short = true;
      const name = folderName(openView(state)?.transcript.cwd || state.newCwd, state.home);
      victim.groups = [[{ text: name, style: { fg: "accent2" } }]];
    } else {
      victim.groups.pop();
    }
  }
  const at: { segment: Segment; from: number; to: number }[] = [];
  let x = 0;
  for (const p of parts) {
    const groups = p.groups.filter((g) => g.length);
    if (!groups.length) continue;
    if (x) x += 3;
    const w = cells(groups);
    at.push({ segment: p.segment, from: x, to: x + w });
    x += w;
  }
  return { line: joined(parts.flatMap((p) => p.groups)), at };
}

/** The sidebar shows the account's usage, so the bar leaves it out. */
function usageMoved(state: State): boolean {
  const width = sidebarWidth(state);
  const height = state.size.height - (state.settings.layout.statusSpan === "full" ? 2 : 0);
  return width > 0 && usageShown(state, width - 3, height);
}

/** The pill with the bar's focus, drawn in `focus` with an underline, so it follows the theme. */
function focused(state: State, segment: Segment, groups: Span[][]): Span[][] {
  if (state.barFocus !== segment) return groups;
  const { pillLeft, pillRight } = state.settings.glyphs;
  const edge = (s: Span) => !s.style?.bg && (s.text === pillLeft || s.text === pillRight) && s.text !== "";
  const focus = (s: Span): Span => {
    if (edge(s)) return { ...s, style: { ...s.style, fg: "focus" } };
    return { ...s, style: { ...s.style, fg: "onAccent", bg: "focus", bold: true, underline: true } };
  };
  return groups.map((g) => g.map(focus));
}

function segmentGroups(state: State, segment: Segment): Span[][] {
  const { glyphs } = state.settings;
  const view = openView(state);
  const agents = view ? Object.values(view.transcript.agents) : [];
  const agent = openAgent(state);
  switch (segment) {
    case "model":
      if (!agent?.model) return [];
      return [
        pill(
          [modelLabel(state, agent), agent.effort, agent.ultracode && "ultracode"].filter(Boolean).join(" "),
          modelRole(agent.resolved ?? agent.model),
          glyphs,
        ),
      ];
    case "profile":
      if (state.profiles.length <= 1) return [];
      return [pill(profileLabel(state.profiles, agent?.profile ?? "default"), "accent2", glyphs)];
    case "account": {
      const id = agent?.profile ?? "default";
      const account = state.profiles.find((p) => p.id === id)?.account;
      if (!account) return state.profiles.length ? [[{ text: "not signed in", style: { fg: "warn" } }]] : [];
      return [pill([profileLabel(state.profiles, id), account.plan].filter(Boolean).join(" "), "info", glyphs)];
    }
    case "mode": {
      const mode = agent?.mode;
      if (!mode || mode === "default") return [];
      const name = modesOf(state).find((m) => m.id === mode)?.name ?? mode;
      return [pill(name, state.settings.layout.modeRoles[mode] ?? "warn", glyphs)];
    }
    case "changes": {
      const totals = changeTotals(state);
      if (!totals) return [];
      return [
        [
          { text: `${glyphs.plus}${totals.added}`, style: { fg: "diffAdded" } },
          { text: ` ${glyphs.minus}${totals.removed}`, style: { fg: "diffRemoved" } },
        ],
      ];
    }
    case "background": {
      const n = backgroundTasks(state).length;
      if (!n) return [];
      return [[{ text: `${n} in background`, style: { fg: "accent2" } }]];
    }
    case "subagents": {
      const n = view ? runningSubagents(view.transcript.turns.flatMap((t) => t.items)).length : 0;
      if (n) {
        return [
          [{ text: `${spinner(glyphs, state.now)} ${n} subagent${n === 1 ? "" : "s"}`, style: { fg: "accent" } }],
        ];
      }
      const listed = overviewRows(view).length;
      if (!listed) return [];
      return [[{ text: `${listed} subagent${listed === 1 ? "" : "s"}`, style: { fg: "textMute" } }]];
    }
    case "worker": {
      const where = workerOf(state);
      if (!where) return [];
      // A device that only lends a folder runs its own sessions on itself: its folder says enough.
      // A session another guest shares is on a computer it is never told of, so not said away.
      if (isOwn(state)) {
        const mine = openView(state)?.transcript.worker?.device === state.device?.id;
        return where.away && mine ? [[{ text: "folder not shared now", style: { fg: "warn" } }]] : [];
      }
      const group: Span[] = [{ text: `on ${where.text}`, style: { fg: "textDim" } }];
      if (where.away) group.push({ text: "  away", style: { fg: "warn" } });
      return [group];
    }
    case "state": {
      const groups: Span[][] = [];
      let now: Span | undefined;
      if (openQuestion(view)) now = { text: `${glyphs.waiting} waiting for you`, style: { fg: "warn", bold: true } };
      else if (running(view)) now = { text: `${spinner(glyphs, state.now)} working`, style: { fg: "accent" } };
      else if (agent?.state === "failed") now = { text: "failed", style: { fg: "error" } };
      else if (agent?.state === "needs_login") now = { text: "needs login", style: { fg: "warn" } };
      else if (agent?.state === "starting")
        now = { text: `${spinner(glyphs, state.now)} starting`, style: { fg: "textDim" } };
      if (now) groups.push([now]);
      const others = state.sessions.filter(
        (info) => info.id !== state.open && markOf(state, info) === "waiting",
      ).length;
      if (others) {
        const text = `${glyphs.waiting} ${others} other${others > 1 ? "s" : ""} waiting`;
        groups.push([{ text, style: { fg: "warn", bold: true } }]);
      }
      return groups;
    }
    case "folder":
      return [[{ text: home(view?.transcript.cwd || state.newCwd, state.home), style: { fg: "accent2" } }]];
    case "title":
      return view?.transcript.title ? [[{ text: view.transcript.title, style: { fg: "textDim" } }]] : [];
    case "context": {
      const c = agent?.context;
      if (!c || c.windowTokens <= 0) return [];
      const bar = meter(
        1 - c.usedTokens / c.windowTokens,
        glyphs,
        state.settings.layout.meterUsedFirst,
        10,
        c.compactAt && c.compactAt / c.windowTokens,
      );
      const used = { text: ` ${tokens(c.usedTokens)}/${tokens(c.windowTokens)}`, style: { fg: bar.role } };
      return [[{ text: "ctx ", style: { fg: "textMute" } }, ...bar.spans, used]];
    }
    case "limits": {
      const mine = state.standing[agent?.profile ?? "default"] ?? [];
      return mine.length
        ? [...standingGroups(state, mine), ...reserveGroups(limitWindows(state, agent), mine)]
        : limitGroups(state, limitWindows(state, agent));
    }
    case "cost": {
      const usd = agents.reduce((sum, a) => sum + (a.usage.costUsd ?? 0), 0);
      return usd ? [[{ text: cost(usd), style: { fg: "textDim" } }]] : [];
    }
    case "tokens": {
      const n = agents.reduce(
        (sum, a) => sum + a.usage.input + a.usage.output + a.usage.cacheRead + a.usage.cacheWrite,
        0,
      );
      return n ? [[{ text: `${tokens(n)} tokens`, style: { fg: "textMute" } }]] : [];
    }
    case "connection": {
      const core = state.core ?? "the computer that runs the agents";
      if (state.connection.state === "lost") {
        const wait = Math.max(0, Math.ceil(((state.connection.retryAt ?? state.now) - state.now) / 1000));
        const why = state.connection.reason ? `: ${state.connection.reason}` : "";
        const retry = wait ? ` in ${wait}s` : "";
        return [[{ text: `${core} lost${why}, retrying${retry}`, style: { fg: "error", bold: true } }]];
      }
      const said = (text: string, style: Span["style"]) => [[{ text, style }]];
      if (state.connection.state === "refused") return said(`${core} refused this device`, { fg: "error", bold: true });
      if (state.connection.state === "removed") return said(`${core} removed this device`, { fg: "error", bold: true });
      if (state.connection.state === "waiting") return said(`${core} waits to approve this device`, { fg: "warn" });
      if (state.connection.state === "connecting") {
        return said(state.core ? `connecting to ${core}` : "connecting", { fg: "textMute" });
      }
      return state.core ? said(`on ${core}`, { fg: "textMute" }) : [];
    }
    case "core":
      if (!state.staleCore) return [];
      return [
        [{ text: "the core is older than this wisp", style: { fg: "warn" } }],
        [{ text: "wisp restart", style: { fg: "textMute" } }],
      ];
    case "notice": {
      if (!state.notice || state.notice.until <= state.now) return [];
      const groups: Span[][] = [[{ text: state.notice.text, style: { fg: state.notice.role } }]];
      if (state.notice.detail) groups.push([{ text: state.notice.detail, style: { fg: "textMute" } }]);
      return groups;
    }
    case "help":
      return [[{ text: `${state.settings.keys.help[0] ?? ""} - keys`, style: { fg: "textMute" } }]];
  }
}

/** What a screen keeps from the bar: the notice, and the connection when it is not healthy. */
export function screenAlert(state: State): Line {
  const healthy = state.connection.state === "connected" || state.connection.state === "connecting" || !state.core;
  const groups = [...segmentGroups(state, "notice"), ...(healthy ? [] : segmentGroups(state, "connection"))];
  return joined(groups);
}

/** Where the open session, or the next new one, runs when on another computer. */
function workerOf(state: State) {
  if (state.open === undefined) {
    return state.newWorker ? sessionWorker(state, undefined, state.newWorker) : undefined;
  }
  const view = openView(state);
  const name = view?.transcript.worker?.name ?? state.sessions.find((s) => s.id === state.open)?.worker;
  return sessionWorker(state, view, name);
}

/** The open agent's profile's limits. Per backend only from a core that does not say the profile. */
export function limitWindows(state: State, agent: AgentView | undefined): LimitWindow[] {
  if (Object.keys(state.profileLimits).length) return state.profileLimits[agent?.profile ?? "default"] ?? [];
  const only = Object.keys(state.limits).length === 1 ? Object.keys(state.limits)[0] : undefined;
  const backend = agent?.backend ?? only;
  return backend ? (state.limits[backend] ?? []) : [];
}

/** One group per limit window. Within `width`, the meter shortens, then the reset time goes. */
export function limitGroups(state: State, list: LimitWindow[], width?: number): Span[][] {
  const { glyphs } = state.settings;
  const { limits, limitLabels } = state.settings.layout;
  const windows = list.filter((w) => limits.includes(w.name));
  return windows
    .sort((a, b) => limits.indexOf(a.name) - limits.indexOf(b.name))
    .map((w) => {
      const left = leftPercent(w.usedPercent);
      const label = `${windowLabel(w.name, limitLabels)} `;
      let reset = w.resetsAt ? ` ${resetTime(w.resetsAt, state.now)}` : "";
      let size = 10;
      if (width !== undefined) {
        const rest = () => Bun.stringWidth(label + reset) + ` ${left}%`.length;
        if (width - rest() < 4) reset = "";
        size = Math.max(3, Math.min(10, width - rest()));
      }
      const bar = meter(Number(left) / 100, glyphs, state.settings.layout.meterUsedFirst, size);
      const group: Span[] = [
        { text: label, style: { fg: "textMute" } },
        ...bar.spans,
        { text: ` ${left}%`, style: { fg: bar.role } },
      ];
      if (reset) group.push({ text: reset, style: { fg: "textMute" } });
      return group;
    });
}

/**
 * A limited device's own windows, one group each, under a `yours` mark (kb/guest-limits.md). The
 * meter is what is left of its allowance, the number what it burnt of it and what it was given.
 * Within `width`, the meter shortens, then the reset time goes.
 */
export function standingGroups(state: State, list: StandingWindow[], width?: number): Span[][] {
  const { glyphs } = state.settings;
  const { limits, limitLabels } = state.settings.layout;
  const windows = list
    .filter((w) => limits.includes(w.name) && w.allowance > 0)
    .sort((a, b) => limits.indexOf(a.name) - limits.indexOf(b.name));
  if (!windows.length) return [];
  const groups: Span[][] = [[{ text: "yours", style: { fg: "textMute" } }]];
  for (const w of windows) {
    const left = Math.max(0, Math.min(1, 1 - w.used / w.allowance));
    const label = `${windowLabel(w.name, limitLabels)} `;
    const number = ` ~${points(w.used)} of ${points(w.allowance)}`;
    let reset = w.resetsAt ? ` ${resetTime(w.resetsAt, state.now)}` : "";
    let size = 10;
    if (width !== undefined) {
      if (width - Bun.stringWidth(label + number + reset) < 4) reset = "";
      size = Math.max(3, Math.min(10, width - Bun.stringWidth(label + number + reset)));
    }
    const bar = meter(left, glyphs, state.settings.layout.meterUsedFirst, size);
    const group: Span[] = [
      { text: label, style: { fg: "textMute" } },
      ...bar.spans,
      { text: number, style: { fg: bar.role } },
    ];
    if (reset) group.push({ text: reset, style: { fg: "textMute" } });
    groups.push(group);
  }
  return groups;
}

/** The account's own percent, once it reaches the owner's reserve: that is what stops a guest. */
export function reserveGroups(list: LimitWindow[], standing: StandingWindow[] = []): Span[][] {
  return list
    .filter((w) => {
      const reserve = standing.find((s) => s.name === w.name)?.reserve;
      return reserve !== undefined && w.usedPercent >= reserve;
    })
    .map((w) => [{ text: `account ${Math.round(w.usedPercent)}% used`, style: { fg: "warn" } }]);
}

/** The model's name for its pill. `default` shows the model it resolves to, since "Default" says nothing there. */
export function modelLabel(state: State, agent: AgentView): string {
  const lists = [state.choices.get(state.open ?? ""), ...state.choices.values()];
  const listed = (id: string) => lists.map((c) => c?.models.find((m) => m.id === id)?.name).find(Boolean);
  const model = agent.model ?? "";
  if (model === "default" && agent.resolved) return listed(agent.resolved) ?? readableModel(agent.resolved);
  return listed(model) ?? agent.modelName ?? model.replace(/^claude-/, "");
}

export { readableModel };
