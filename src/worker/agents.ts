// The custom agents of this computer's Claude Code, sent with the worker's offer (kb/worker-custom-agents.md).
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AGENT_LIMITS, type WorkerAgent } from "../protocol.ts";

const NAME = /^[A-Za-z0-9_-]{1,64}$/;

/** The user's agents, then the project's, which win on a name both have, as in Claude Code. */
export function readAgents(root: string, home = homedir(), config = process.env.CLAUDE_CONFIG_DIR): WorkerAgent[] {
  const byName = new Map<string, WorkerAgent>();
  for (const dir of [join(config || join(home, ".claude"), "agents"), join(root, ".claude", "agents")]) {
    for (const agent of agentsIn(dir)) byName.set(agent.name, agent);
  }
  return [...byName.values()].slice(0, AGENT_LIMITS.agents);
}

function agentsIn(dir: string): WorkerAgent[] {
  let names: string[];
  try {
    names = readdirSync(dir)
      .filter((n) => n.endsWith(".md"))
      .sort();
  } catch {
    return [];
  }
  return names.flatMap((n) => {
    try {
      const agent = parseAgent(readFileSync(join(dir, n), "utf8"));
      return agent ? [agent] : [];
    } catch {
      return [];
    }
  });
}

/** A definition file: `---` frontmatter with name, description, and maybe tools and model, then the prompt. */
export function parseAgent(text: string): WorkerAgent | undefined {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text.replace(/^\uFEFF/, ""));
  if (!m) return undefined;
  const fields = frontmatter(m[1]!);
  const name = fields.name?.trim();
  const description = fields.description?.trim();
  const prompt = m[2]!.trim();
  if (!name || !NAME.test(name) || !description || !prompt) return undefined;
  const tools = fields.tools
    ?.split(/[,\n]/)
    .map((t) =>
      t
        .trim()
        .replace(/^- /, "")
        .replace(/^["']|["']$/g, ""),
    )
    .filter(Boolean)
    .slice(0, AGENT_LIMITS.tools);
  const model = fields.model?.trim();
  return {
    name,
    description: description.slice(0, AGENT_LIMITS.description),
    prompt: prompt.slice(0, AGENT_LIMITS.prompt),
    ...(tools?.length ? { tools } : {}),
    ...(model && model !== "inherit" ? { model } : {}),
  };
}

/** `key: value` lines, a quoted value unquoted, and a `|`, `>` or list value from the indented lines under it. */
function frontmatter(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const kv = /^([A-Za-z_][\w-]*):\s*(.*)$/.exec(lines[i]!);
    if (!kv) continue;
    let value = kv[2]!.trim();
    if (value === "" || value === "|" || value === ">" || value === "|-" || value === ">-") {
      const block: string[] = [];
      while (i + 1 < lines.length && /^(\s+|- )/.test(lines[i + 1]!)) block.push(lines[++i]!.trim());
      value = block.join(value.startsWith(">") ? " " : "\n");
    } else if (/^\[.*\]$/.test(value)) {
      value = value.slice(1, -1);
    } else if (/^(".*"|'.*')$/.test(value)) {
      value = value.slice(1, -1);
    }
    out[kv[1]!] = value;
  }
  return out;
}
