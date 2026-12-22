// The model, effort and mode last picked on this page, for the next new session on that core and
// computer and that agent, as the terminal keeps them (src/tui/remember.ts). Never yolo, never ultracode.
type Choice = { model?: string; effort?: string; mode?: string };

const KEY = "wisp.choices";
const YOLO = "bypassPermissions";

function all(): Record<string, Choice> {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Choice>;
  } catch {
    return {};
  }
}

/** Where a session runs, and its agent. */
export type Where = { core: string | undefined; worker: string | undefined; backend: string | undefined };

/** A model and an effort are one agent's own, so each agent's choices are kept apart. */
const slot = ({ core, worker, backend }: Where) => {
  const place = `${core ?? ""}|${worker ?? ""}`;
  return backend && backend !== "claude" ? `${place}|${backend}` : place;
};

/** Notes a change the core took. */
export function rememberChange(where: Where, change: Choice) {
  const kept = all();
  const choice = { ...kept[slot(where)] };
  if (change.model) choice.model = change.model;
  if (change.effort) choice.effort = change.effort;
  if (change.mode && change.mode !== YOLO) choice.mode = change.mode;
  kept[slot(where)] = choice;
  try {
    localStorage.setItem(KEY, JSON.stringify(kept));
  } catch {
    // A page without storage keeps nothing, as it keeps no pairing.
  }
}

/** Sends the remembered choices to a new session, each on its own, a refusal leaving the default quietly. */
export async function applyRemembered(
  ask: (body: object, core?: string) => Promise<unknown>,
  where: Where,
  session: string,
) {
  const choice = all()[slot(where)] ?? {};
  for (const [key, value] of Object.entries(choice)) {
    if (key === "mode" && value === YOLO) continue;
    await ask({ type: "configure_agent", session, [key]: value }, where.core).catch(() => {});
  }
}
