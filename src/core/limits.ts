import type { CoreMessage, LimitWindow } from "../protocol.ts";
import type { UsageAnswer } from "./driver.ts";
import { LimitHistory } from "./limit-history.ts";
import { type Clock, limitsRefresher } from "./limits-refresh.ts";
import { limitsStore } from "./limits-store.ts";
import { backendOf, type ProfileSpec } from "./profiles.ts";

export type CoreLimitsOptions = {
  data: string;
  note(line: string): void;
  broadcast(message: CoreMessage): void;
  profiles(): ProfileSpec[];
  needsLogin(id: string): boolean;
  everyMinutes(): number;
  /** Asks the agent of a profile for its's limits. Without it the core learns limits from turns only. */
  usage?(profile: ProfileSpec): Promise<UsageAnswer>;
  clock?: Clock;
};

/**
 * The core's plan limits: kept on disk, learned from turns and asked of each profile's agent, and sent to
 * every client with when they were learned (kb/limits-asked.md).
 */
export function coreLimits(o: CoreLimitsOptions) {
  const store = limitsStore(o.data, o.clock?.now);
  const history = new LimitHistory(o.data);
  const take = (backend: string, profile: string, windows: LimitWindow[], at?: number) => {
    if (!store.set(backend, profile, windows, at)) return;
    const kept = store.get(backend, profile)!;
    history.add(profile, windows, kept.at ?? (o.clock?.now ?? Date.now)());
    o.broadcast({ type: "limits", ...kept });
  };
  let refresher: ReturnType<typeof limitsRefresher> | undefined;
  if (o.usage) {
    refresher = limitsRefresher({
      profiles: o.profiles,
      needsLogin: o.needsLogin,
      everyMinutes: o.everyMinutes,
      ask: o.usage,
      learned: (profile, windows, at) =>
        take(backendOf(o.profiles().find((p) => p.id === profile)), profile, windows, at),
      note: o.note,
      ...(o.clock ? { clock: o.clock } : {}),
    });
  }
  return {
    /** A turn reported a profile's limits. */
    reported(backend: string, profile: string, windows: LimitWindow[]) {
      refresher?.reported(profile);
      // A window the turn does not name, such as a model's own week, stays as asked until it resets.
      const now = (o.clock?.now ?? Date.now)();
      const named = (w: LimitWindow) => windows.some((n) => n.name === w.name);
      const others = (store.get(backend, profile)?.windows ?? []).filter(
        (w) => !named(w) && (w.resetsAt === undefined || w.resetsAt > now),
      );
      take(backend, profile, [...windows, ...others]);
    },
    /** Every kept list, as `limits` messages for a client that just connected. */
    messages: (): CoreMessage[] => store.all().map((k) => ({ type: "limits", ...k })),
    all: () => store.all(),
    /** A window's kept readings over time, oldest first, for the rate (plan-rate.ts). */
    readings: (profile: string, window: string) => history.readings(profile, window),
    /** A client asked for fresh limits. False for a profile the config does not name. */
    request: (profile?: string) => {
      if (refresher) return refresher.request(profile);
      return profile === undefined || o.profiles().some((p) => p.id === profile);
    },
    stop: () => refresher?.stop(),
  };
}
