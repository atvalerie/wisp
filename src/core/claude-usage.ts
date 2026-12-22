import { homedir } from "node:os";
import { query, type SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { claudeProgram } from "../claude-program.ts";
import type { LimitWindow } from "../protocol.ts";
import { claudeConfigDir } from "./catalog.ts";
import { claudeEnv, createInbox, runningQuery } from "./claude.ts";
import type { ProfileSpec } from "./profiles.ts";

/** Claude Code's name for the call that answers its own `/usage`. Experimental: checked before each use. */
const METHOD = "usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET";
/** The windows a turn's `rate_limit_event` can also name, so the two sources merge under one name. */
const WINDOWS = ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"];
export const USAGE_DEADLINE_MS = 10_000;

/** `nothing`: plan limits do not apply, or the answer has a shape not known. */
export type UsageAnswer = { windows: LimitWindow[] } | { nothing: true } | { unsupported: true };

export type UsageOptions = {
  keepApiKey: boolean;
  /** Claude Code itself. Tests give their own. */
  query?: typeof query;
  deadlineMs?: number;
};

/** Asks Claude Code for a profile's plan limits without a model request (kb/limits-asked.md). */
export async function claudeUsage(profile: ProfileSpec, options: UsageOptions): Promise<UsageAnswer> {
  const live = options.query ? undefined : runningQuery(profile.dir ?? claudeConfigDir());
  if (live) return ask(live, options.deadlineMs);
  const inbox = createInbox<SDKUserMessage>();
  const probe = (options.query ?? query)({
    prompt: inbox,
    options: {
      cwd: homedir(),
      env: claudeEnv(options.keepApiKey, profile.dir),
      pathToClaudeCodeExecutable: claudeProgram(),
    },
  });
  try {
    return await ask(probe, options.deadlineMs);
  } finally {
    inbox.end();
    probe.close();
  }
}

async function ask(q: object, deadlineMs = USAGE_DEADLINE_MS): Promise<UsageAnswer> {
  const method = (q as Record<string, unknown>)[METHOD];
  if (typeof method !== "function") return { unsupported: true };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("Claude Code did not answer in time")), deadlineMs);
  });
  try {
    const response: unknown = await Promise.race([method.call(q, { skipBehaviors: true }), late]);
    const windows = usageWindows(response);
    return windows ? { windows } : { nothing: true };
  } finally {
    clearTimeout(timer);
  }
}

/** The plan windows of a `/usage` answer, as `rate_limit_event` names them. */
export function usageWindows(response: unknown): LimitWindow[] | undefined {
  const r = response as { rate_limits_available?: unknown; rate_limits?: unknown } | null;
  if (typeof r !== "object" || r === null || r.rate_limits_available !== true) return undefined;
  const limits = r.rate_limits;
  if (typeof limits !== "object" || limits === null || Array.isArray(limits)) return undefined;
  const windows: LimitWindow[] = [];
  for (const name of WINDOWS) {
    const w = (limits as Record<string, unknown>)[name] as
      | { utilization?: unknown; utilization_precise?: unknown; resets_at?: unknown }
      | null
      | undefined;
    if (typeof w !== "object" || w === null) continue;
    // The precise number is for display, but only `utilization` says a limit is reached.
    const used = percent(w.utilization) === 100 ? 100 : (percent(w.utilization_precise) ?? percent(w.utilization));
    if (used === undefined) continue;
    const resets = typeof w.resets_at === "string" ? Date.parse(w.resets_at) : NaN;
    windows.push({
      name,
      usedPercent: Math.round(used * 10) / 10,
      ...(Number.isFinite(resets) ? { resetsAt: resets } : {}),
    });
  }
  for (const w of scoped((limits as { limits?: unknown }).limits)) {
    if (!windows.some((had) => had.name === w.name)) windows.push(w);
  }
  return windows;
}

/** The weekly windows that count one model only, named after it as the answer shows it: `seven_day_fable`. */
function scoped(rows: unknown): LimitWindow[] {
  if (!Array.isArray(rows)) return [];
  const out: LimitWindow[] = [];
  for (const row of rows.slice(0, 32) as {
    kind?: unknown;
    percent?: unknown;
    percent_precise?: unknown;
    resets_at?: unknown;
    scope?: { model?: { display_name?: unknown } | null } | null;
  }[]) {
    if (typeof row !== "object" || row === null || row.kind !== "weekly_scoped") continue;
    const model = row.scope?.model?.display_name;
    let slug = "";
    if (typeof model === "string") {
      slug = model
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "_")
        .replace(/^_|_$/g, "")
        .slice(0, 24);
    }
    const used = percent(row.percent) === 100 ? 100 : (percent(row.percent_precise) ?? percent(row.percent));
    if (!slug || used === undefined) continue;
    const resets = typeof row.resets_at === "string" ? Date.parse(row.resets_at) : NaN;
    out.push({
      name: `seven_day_${slug}`,
      usedPercent: Math.round(used * 10) / 10,
      ...(Number.isFinite(resets) ? { resetsAt: resets } : {}),
    });
  }
  return out;
}

function percent(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100 ? value : undefined;
}
