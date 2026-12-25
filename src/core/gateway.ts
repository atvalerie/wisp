// Profiles whose agent runs on another provider's API through Nexus (kb/nexus-gateway.md): their
// folder, sign-in, account and models. What the agent itself does stays its driver's.
import { join } from "node:path";
import type { Account, ModelOption } from "../protocol.ts";
import type { UsageAnswer } from "./driver.ts";
import { claudeModelId, codexCan, codexSlug, savedModels, writeGatewayFolder } from "./gateway-folder.ts";
import { knownStatus, type NexusModel, nexusArgs, nexusModels, nexusProgram, nexusStatus } from "./nexus.ts";
import { forgetNexusUsage, nexusUsage } from "./nexus-usage.ts";
import type { ProfileSpec } from "./profiles.ts";

/** Gives each gateway profile its folder under `<data>/gateways/` and writes it. Returns what failed. */
export function placeGateways(specs: ProfileSpec[], data: string): { specs: ProfileSpec[]; problems: string[] } {
  const problems: string[] = [];
  const placed = specs.map((spec) => {
    if (!spec.gateway) return spec;
    const at = { ...spec, dir: join(data, "gateways", spec.id) };
    const problem = writeGatewayFolder(at);
    if (problem) problems.push(problem);
    return at;
  });
  return { specs: placed, problems };
}

/** `nexus login`, with the profile's `--home`. */
export const gatewaySignIn = (spec: ProfileSpec) => ["nexus", ...nexusArgs(spec.gateway?.home, "login")];

/** Why a gateway profile cannot run now, from what is known without asking. */
export function gatewayProblem(spec: ProfileSpec): string | undefined {
  if (!nexusProgram()) return "Nexus is not installed. Install it from https://nexus.fireworks.ai";
  if (knownStatus(spec.gateway?.home)?.signedIn === false) {
    return `Nexus is not signed in. Sign in with: ${gatewaySignIn(spec).join(" ")}`;
  }
  return undefined;
}

/** What a turn that failed to authenticate tells the person. */
export function gatewayLoginMessage(spec: ProfileSpec): string {
  return `Nexus is not signed in for the profile ${spec.id}, or its key expired. Run \`${gatewaySignIn(spec).join(" ")}\` in a terminal, then send the prompt again.`;
}

/** The account Nexus reports. Fireworks could not be reached: shown signed in, without an email. */
export async function gatewayAccount(spec: ProfileSpec): Promise<Account | undefined> {
  const status = await nexusStatus(spec.gateway?.home);
  if (status.signedIn === false) return undefined;
  return { ...(status.email ? { email: status.email } : {}), provider: "fireworks" };
}

/** Nexus's models by profile folder, asked once until the profile is refreshed. */
const kept = new Map<string, Promise<NexusModel[]>>();

/** Nexus's models for the profile, saved in its folder so Codex's catalog lists them. */
export function nexusListed(spec: ProfileSpec): Promise<NexusModel[]> {
  const key = spec.dir ?? spec.id;
  const known = kept.get(key);
  if (known) return known;
  const asked = nexusModels(spec.gateway?.home).then((models) => {
    writeGatewayFolder(spec, models);
    return models;
  });
  kept.set(key, asked);
  asked.catch(() => kept.delete(key));
  return asked;
}

export function gatewayForget(spec: ProfileSpec) {
  kept.delete(spec.dir ?? spec.id);
  forgetNexusUsage(spec.gateway?.home);
}

/** The Nexus pass windows, or nothing while Nexus cannot run. */
export async function gatewayUsage(spec: ProfileSpec): Promise<UsageAnswer> {
  if (gatewayProblem(spec)) return { nothing: true };
  const windows = await nexusUsage(spec.gateway?.home);
  return windows.length ? { windows } : { nothing: true };
}

/** The picker's rows: Nexus's models in the agent's own ids, the profile's model first if Nexus lists none. */
export async function gatewayModels(spec: ProfileSpec): Promise<ModelOption[]> {
  const models = await nexusListed(spec).catch(() => (spec.dir ? savedModels(spec.dir) : []));
  const chosen = spec.gateway?.model ?? "auto";
  const listed = models.some((m) => m.id === chosen) ? models : [{ id: chosen, name: chosen }, ...models];
  const codex = spec.agent === "codex";
  return listed
    .filter((m) => !codex || codexCan(m.id))
    .map((m) => ({
      id: codex ? codexSlug(m.id) : claudeModelId(m.id, models),
      name: m.name,
      description: "",
      efforts: codex ? ["low", "medium", "high"] : [],
    }));
}

/** The model a gateway profile runs when none is chosen, in the agent's own id. */
export function gatewayModel(spec: ProfileSpec, rows: ModelOption[]): string {
  const chosen = spec.gateway?.model ?? "auto";
  return spec.agent === "codex"
    ? codexSlug(chosen)
    : (rows.find((r) => r.id.replace(/\[1m\]$/, "") === chosen)?.id ?? chosen);
}
