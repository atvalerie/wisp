import type { Profile } from "../protocol.ts";

/** Which agent an account is of, when it is not Claude Code. */
export const AGENT_NAMES: Record<string, string> = { codex: "Codex" };

export const agentName = (backend: string) => AGENT_NAMES[backend] ?? "Claude";

/** The agent a profile runs on, by its id. */
export const backendOf = (profile: Profile | undefined) => profile?.backend ?? "claude";

const GATEWAY_NAMES: Record<string, string> = { nexus: "Nexus" };

/** What a profile is beside Claude Code on its own sign-in, as "Codex" or "Claude on Nexus". Empty when that. */
export function accountKind(profile: Profile): string {
  const backend = backendOf(profile);
  if (!profile.gateway) return AGENT_NAMES[backend] ?? "";
  return `${agentName(backend)} on ${GATEWAY_NAMES[profile.gateway] ?? profile.gateway}`;
}

/** The agents a prompt may start with the name of, as `@codex`, for the list over an `@` word at its start. */
export function mentionable(profiles: Profile[], query: string): { id: string; label: string; description: string }[] {
  const backends = [...new Set(profiles.filter((p) => p.available).map(backendOf))];
  if (backends.length < 2) return [];
  return backends
    .filter((b) => b.startsWith(query.toLowerCase()))
    .map((b) => ({ id: `@${b}`, label: b, description: `ask ${agentName(b)}, here` }));
}

const ORGANIZATION = /^\s*(\S+)[^'’]*['’]s?\s+(organi[sz]ation|org|workspace|team)\s*$/i;

/** Undefined when responses are not labelled. A profile no longer configured shows its raw id. */
export function responseNamer(
  profiles: Profile[],
  mode: "auto" | "always" | "never",
): ((id: string | undefined) => string | undefined) | undefined {
  if (mode === "never" || (mode === "auto" && profiles.length < 2)) return undefined;
  return (id) => (id === undefined ? undefined : profileLabel(profiles, id));
}

/** The config's `label`, else the first name in "Ann's Organization", else "acc 1" by position. Never the email. */
export function profileLabel(profiles: Profile[], id: string): string {
  const at = profiles.findIndex((p) => p.id === id);
  const profile = profiles[at];
  if (!profile) return id;
  if (profile.label) return profile.label;
  const name = ORGANIZATION.exec(profile.account?.organization ?? "")?.[1];
  return name && !name.includes("@") ? name : `acc ${at + 1}`;
}
