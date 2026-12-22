import type { LimitWindow } from "../protocol.ts";
import type { UsageAnswer } from "./driver.ts";
import { type Backend, backendOf, type ProfileSpec } from "./profiles.ts";

/** A profile asked this recently is not asked again, on request or on schedule. */
export const ASK_SPACING_MS = 30_000;
/** A turn that reported limits this recently makes the scheduled ask needless. */
export const TURN_FRESH_MS = 60_000;
/** The first round, shortly after the core started. */
export const FIRST_ROUND_MS = 5_000;
/** How often an `[agent] limitsEvery = 0` is looked at again, to start once it is set. */
const IDLE_CHECK_MS = 60_000;

const NAMES: Record<Backend, string> = { claude: "Claude Code", codex: "Codex" };

export type Clock = {
  now(): number;
  later(f: () => void, ms: number): { cancel(): void };
};
const realClock: Clock = {
  now: Date.now,
  later(f, ms) {
    const t = setTimeout(f, ms);
    t.unref?.();
    return { cancel: () => clearTimeout(t) };
  },
};

export type RefresherOptions = {
  profiles(): ProfileSpec[];
  /** True when the profile is known to need a sign-in: asking it would learn nothing. */
  needsLogin(id: string): boolean;
  /** `[agent] limitsEvery`, in minutes. 0 is off. */
  everyMinutes(): number;
  ask(profile: ProfileSpec): Promise<UsageAnswer>;
  /** Where what was learned goes: the same hook a turn's limits go through. */
  learned(profile: string, windows: LimitWindow[], at: number): void;
  note(line: string): void;
  clock?: Clock;
};

/** Asks its agent for each profile's plan limits in turn: after start, every `limitsEvery`, and on request. */
export function limitsRefresher(o: RefresherOptions) {
  const clock = o.clock ?? realClock;
  const queue: string[] = [];
  const asked = new Map<string, number>();
  const reported = new Map<string, number>();
  const failing = new Set<string>();
  let working = false;
  /** Agents whose installed version cannot be asked. */
  const unsupported = new Set<Backend>();
  let stopped = false;
  let timer = clock.later(round, FIRST_ROUND_MS);

  const agentOf = (id: string) => backendOf(o.profiles().find((p) => p.id === id));

  /** Queues the profiles not asked in the last 30 s. `scheduled` also skips fresh ones from a turn. */
  function enqueue(ids: string[], scheduled: boolean) {
    const now = clock.now();
    for (const id of ids) {
      if (queue.includes(id) || o.needsLogin(id) || unsupported.has(agentOf(id))) continue;
      if (now - (asked.get(id) ?? -Infinity) < ASK_SPACING_MS) continue;
      if (scheduled && now - (reported.get(id) ?? -Infinity) < TURN_FRESH_MS) continue;
      queue.push(id);
    }
    void work();
  }

  function round() {
    if (stopped) return;
    const every = o.everyMinutes();
    if (every > 0) {
      enqueue(
        o.profiles().map((p) => p.id),
        true,
      );
    }
    timer = clock.later(round, every > 0 ? every * 60_000 : IDLE_CHECK_MS);
  }

  /** Asks the queued profiles in turn. Never two at once. */
  async function work() {
    if (working) return;
    working = true;
    try {
      while (queue.length && !stopped) {
        const id = queue.shift()!;
        const spec = o.profiles().find((p) => p.id === id);
        if (!spec || unsupported.has(backendOf(spec))) continue;
        asked.set(id, clock.now());
        try {
          const answer = await o.ask(spec);
          failing.delete(id);
          if ("unsupported" in answer) {
            const agent = backendOf(spec);
            unsupported.add(agent);
            o.note(`limits: this ${NAMES[agent]} cannot be asked for its usage limits, they are shown from turns only`);
          } else if ("windows" in answer && !stopped) {
            o.learned(id, answer.windows, clock.now());
          }
        } catch {
          // Quiet: the reason may name the account, and a streak is said once.
          if (!failing.has(id)) o.note(`limits: the usage limits of ${id} could not be read`);
          failing.add(id);
        }
      }
    } finally {
      working = false;
    }
  }

  return {
    /** A client asked: `profile`, or every profile. False for a profile the config does not name. */
    request(profile?: string): boolean {
      const ids = o.profiles().map((p) => p.id);
      if (profile !== undefined && !ids.includes(profile)) return false;
      enqueue(profile === undefined ? ids : [profile], false);
      return true;
    },
    reported(profile: string) {
      reported.set(profile, clock.now());
    },
    get busy() {
      return working;
    },
    stop() {
      stopped = true;
      timer.cancel();
      queue.length = 0;
    },
  };
}
