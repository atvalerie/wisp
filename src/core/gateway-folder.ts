// The config folder of a gateway profile, written by wisp at start and when its table changes
// (kb/nexus-gateway.md). It holds no key: the agent asks Nexus for one.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { keyExport, type NexusModel } from "./nexus.ts";
import type { ProfileSpec } from "./profiles.ts";

/** Fireworks' Anthropic Messages API, for Claude Code. */
export const FIREWORKS_ANTHROPIC = "https://api.fireworks.ai/inference";
/** Fireworks' OpenAI Responses API, for Codex. */
export const FIREWORKS_OPENAI = "https://api.fireworks.ai/inference/v1";

/** What Nexus sets for Claude Code on Fireworks (lib/harnesses/claude/core.mjs, CLAUDE_CODE_BEHAVIOR_ENV). */
const CLAUDE_ENV = {
  ANTHROPIC_BASE_URL: FIREWORKS_ANTHROPIC,
  // A key in the environment outranks apiKeyHelper and would go to Fireworks. Empty counts as unset.
  ANTHROPIC_API_KEY: "",
  ANTHROPIC_AUTH_TOKEN: "",
  ENABLE_TOOL_SEARCH: "true",
  CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING: "1",
  CLAUDE_CODE_DISABLE_EXPLORE_INHERIT_CAP: "1",
};

const MODELS_FILE = "nexus-models.json";
const CATALOG_FILE = "nexus-catalog.json";
const BEGIN = "# wisp: begin. wisp writes this part again from its config";
const END = "# wisp: end";
/** Claude Code reads the window from this suffix and strips it before the request. */
const MILLION = 1_000_000;

/** The model id Claude Code is given: `[1m]` when Nexus says the window is a million or more. */
export function claudeModelId(id: string, models: NexusModel[]): string {
  const context = models.find((m) => m.id === id)?.context ?? 0;
  return context >= MILLION && !id.endsWith("[1m]") ? `${id}[1m]` : id;
}

/** Codex's slug: the ChatGPT app treats a model named `auto` as its own, so the gateway takes `nexus/auto`. */
export const codexSlug = (id: string) => (id === "auto" ? "nexus/auto" : id);

/** Codex's Responses requests break MiniMax's chat template (Nexus leaves it out for Codex too). */
export const codexCan = (id: string) => !/^minimax-/.test(id);

/** The models last listed for the folder, kept so Codex's catalog can be written before Nexus answers. */
export function savedModels(dir: string): NexusModel[] {
  try {
    const read = JSON.parse(readFileSync(join(dir, MODELS_FILE), "utf8")) as unknown;
    return Array.isArray(read) ? (read as NexusModel[]).filter((m) => typeof m?.id === "string") : [];
  } catch {
    return [];
  }
}

/** Writes the folder of a gateway profile, each file only when it changed. Returns why it could not. */
export function writeGatewayFolder(spec: ProfileSpec, models?: NexusModel[]): string | undefined {
  const { dir, gateway } = spec;
  if (!dir || !gateway) return undefined;
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (models) put(join(dir, MODELS_FILE), `${JSON.stringify(models, null, 2)}\n`);
    const known = models ?? savedModels(dir);
    if (spec.agent === "codex") {
      put(join(dir, CATALOG_FILE), `${JSON.stringify({ models: codexCatalog(known, gateway.model) }, null, 2)}\n`);
      const path = join(dir, "config.toml");
      put(path, codexConfig(existsSync(path) ? readFileSync(path, "utf8") : "", spec));
    } else {
      const path = join(dir, "settings.json");
      put(path, claudeSettings(existsSync(path) ? readFileSync(path, "utf8") : "", spec, known));
    }
  } catch (error) {
    return `the folder of ${spec.id} could not be written (${(error as Error).message})`;
  }
  return undefined;
}

function put(path: string, text: string) {
  if (existsSync(path) && readFileSync(path, "utf8") === text) return;
  writeFileSync(path, text, { mode: 0o600 });
}

/** POSIX-quoted, or in double quotes on Windows: Claude Code hands apiKeyHelper to a shell. */
function shellWord(word: string): string {
  if (/^[\w@%+=:,./-]+$/.test(word)) return word;
  if (process.platform === "win32") return `"${word}"`;
  return `'${word.replaceAll("'", "'\\''")}'`;
}

/** Claude Code's settings.json: what the person added stays, wisp's keys are set again. */
export function claudeSettings(before: string, spec: ProfileSpec, models: NexusModel[]): string {
  let settings: Record<string, unknown> = {};
  try {
    const read = JSON.parse(before) as unknown;
    if (typeof read === "object" && read !== null && !Array.isArray(read)) settings = read as Record<string, unknown>;
  } catch {}
  const env = typeof settings.env === "object" && settings.env !== null ? settings.env : {};
  const { command, args } = keyExport(spec.gateway?.home);
  settings.env = { ...env, ...CLAUDE_ENV };
  settings.apiKeyHelper = [command, ...args].map(shellWord).join(" ");
  settings.model = claudeModelId(spec.gateway?.model ?? "auto", models);
  return `${JSON.stringify(settings, null, 2)}\n`;
}

const toml = (value: string) => JSON.stringify(value);

/**
 * Codex's config.toml: wisp's root keys first and its provider table last, each between markers, and
 * whatever Codex or the person wrote between them kept.
 */
export function codexConfig(before: string, spec: ProfileSpec): string {
  const { command, args } = keyExport(spec.gateway?.home);
  const head = [
    BEGIN,
    `model_provider = "fireworks-ai"`,
    `model_catalog_json = ${toml(join(spec.dir ?? "", CATALOG_FILE))}`,
    `model = ${toml(codexSlug(spec.gateway?.model ?? "auto"))}`,
    END,
  ];
  // No ChatGPT sign-in: the exported key is the only credential, in Fireworks' own header.
  const tail = [
    BEGIN,
    "[model_providers.fireworks-ai]",
    `name = "Fireworks"`,
    `base_url = ${toml(FIREWORKS_OPENAI)}`,
    `wire_api = "responses"`,
    "requires_openai_auth = false",
    "supports_websockets = false",
    `gateway_oauth = { credential_export = { command = ${toml(command)}, args = [${args.map(toml).join(", ")}], timeout_ms = 20000 }, delivery = { kind = "header", name = "x-fireworks-api-key", scheme = "Bearer" } }`,
    END,
  ];
  const rest: string[] = [];
  let ours = false;
  for (const line of before.split("\n")) {
    if (line === BEGIN) ours = true;
    else if (line === END) ours = false;
    else if (!ours) rest.push(line);
  }
  const middle = rest.join("\n").trim();
  return `${[head.join("\n"), ...(middle ? [middle] : []), tail.join("\n")].join("\n\n")}\n`;
}

/** Nexus's ladder for every model. Some take `max` too, which Nexus knows from its own table. */
const LEVELS = [
  { effort: "low", description: "Fast responses with lighter reasoning" },
  { effort: "medium", description: "Balances speed and reasoning depth for everyday tasks" },
  { effort: "high", description: "Greater reasoning depth for complex problems" },
];

/** Rows of Codex's `model_catalog_json`, built as Nexus builds them (lib/harnesses/codex/catalog.mjs). */
export function codexCatalog(models: NexusModel[], chosen: string): Record<string, unknown>[] {
  const listed = models.some((m) => m.id === chosen) ? models : [{ id: chosen, name: chosen }, ...models];
  return listed
    .filter((m) => codexCan(m.id))
    .map((m) => {
      const slug = codexSlug(m.id);
      // Nexus's default for a window it does not know.
      const context = m.context ?? MILLION;
      return {
        slug,
        display_name: m.name,
        description: "",
        supported_reasoning_levels: LEVELS,
        shell_type: "shell_command",
        visibility: "list",
        supported_in_api: true,
        priority: 99,
        // Codex's own reviewer model is OpenAI's, which Fireworks does not serve.
        auto_review_model_override: slug,
        // Fireworks serves Responses over HTTP only.
        prefer_websockets: false,
        support_verbosity: true,
        default_verbosity: "low",
        supports_reasoning_summaries: true,
        default_reasoning_summary: "none",
        experimental_supported_tools: [],
        base_instructions: "",
        truncation_policy: { mode: "tokens", limit: 10_000 },
        supports_search_tool: true,
        supports_parallel_tool_calls: true,
        input_modalities: m.vision ? ["text", "image"] : ["text"],
        context_window: context,
        max_context_window: context,
        // Nexus measured that 90% leaves no room to compact on a million-token window.
        auto_compact_token_limit: Math.floor(context * 0.8),
      };
    });
}
