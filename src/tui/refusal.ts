import { KeyMismatch } from "../client/channel.ts";
import { type Connection, Unpaired } from "../client/connection.ts";
import { dialFailure } from "../client/failures.ts";
import { isCurrent } from "./cores.ts";
import { notice, type State } from "./state.ts";

/** This machine's folder and home mean nothing to a core elsewhere: the core's own stand in for them. */
export function elsewhere(state: State, welcome: Connection["welcome"]) {
  if (state.newCwd === state.cwd && !state.lending?.placed) state.newCwd = welcome.cwd;
  state.cwd = welcome.cwd;
  state.home = welcome.home;
}

export const REFUSED_MS = 60_000;

/** Why the computer will not take this device as it is, or undefined when dialling again soon may work. */
export function refusal(
  error: unknown,
  core = "the computer that runs the agents",
): { text: string; state: "removed" | "waiting" | "refused" } | undefined {
  if (error instanceof KeyMismatch) return { text: error.message, state: "refused" };
  if (error instanceof Unpaired && /approved/.test(error.message)) {
    return { text: `waiting for approval on ${core}`, state: "waiting" };
  }
  if (error instanceof Unpaired) return { text: `${core} removed this device`, state: "removed" };
  const failed = dialFailure((error as Error)?.message ?? "");
  return failed.retry === "never" ? { text: `${core}: ${failed.text}`, state: "refused" } : undefined;
}

/** A refusal shown in the computer's state and, the first time, a notice. Returns the wait before dialling again. */
export function refusedNow(state: State, error: unknown, core?: string): number | undefined {
  const why = refusal(error, core);
  if (!why) return undefined;
  const was = state.connection.state;
  state.connection = { state: why.state, reason: why.text, retryAt: Date.now() + REFUSED_MS };
  const who = core ?? "this computer";
  let said = `${who} refused this device`;
  if (why.state === "removed") said = `${isCurrent(state) ? `${who} ` : ""}removed this device`;
  else if (error instanceof KeyMismatch) said = `${who} has another key: someone may be posing as it`;
  if (was !== why.state && why.state !== "waiting") {
    const hint = isCurrent(state) ? `${state.settings.keys.forgetCore[0] ?? ""} - forget` : "/devices - forget";
    notice(state, said, "warn", 20_000, hint);
  }
  return REFUSED_MS;
}

/** A sleep that `wake` ends early, so stopping a link does not wait out its backoff. */
export function napper() {
  let wake: (() => void) | undefined;
  return {
    nap: (ms: number) =>
      new Promise<void>((r) => {
        const timer = setTimeout(r, ms);
        wake = () => {
          clearTimeout(timer);
          r();
        };
      }),
    wake: () => wake?.(),
  };
}
