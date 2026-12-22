// Two agents in one session: who a prompt is for, and what an agent missed while the other had the
// turns (kb/shared-session.md).
import type { AgentId, Event } from "../protocol.ts";
import { type Backend, isBackend } from "./profiles.ts";

export const NAMES: Record<Backend, string> = { claude: "Claude", codex: "Codex" };

/** `@codex fix it`: the agent a prompt starts with the name of, and the rest of it. */
export function addressed(text: string): { backend: Backend; rest: string } | undefined {
  const m = /^\s*@([a-z]+)(?:[,:]\s*|\s+|$)/i.exec(text);
  if (!m) return undefined;
  const name = m[1]!.toLowerCase();
  return isBackend(name) ? { backend: name, rest: text.slice(m[0].length) } : undefined;
}

/** A command such as /compact is read by the agent's own program, so nothing can stand before it. */
export const isCommand = (text: string) => /^\s*\//.test(addressed(text)?.rest ?? text);

/** What an agent is told of the other's turns, newest kept. */
const MAX_TOLD = 60_000;
const MAX_ONE = 8_000;

/** The prompts, replies and changed files of the other agents since `since`, or undefined when there are none. */
export function missed(events: readonly Event[], agent: AgentId, since: number): string | undefined {
  const names = new Map<AgentId, string>();
  const parts: string[] = [];
  const changed = new Map<string, { added: number; removed: number }>();
  let others = false;
  for (const e of events) {
    if (e.type === "agent_added") names.set(e.agent, isBackend(e.backend) ? NAMES[e.backend] : e.backend);
    if (e.seq <= since || !("agent" in e) || e.agent === agent) continue;
    const name = names.get(e.agent) ?? "The other agent";
    if (e.type === "prompt" && e.by.kind !== "agent") {
      const pictures = e.images?.length ? ` [with ${e.images.length} picture${e.images.length === 1 ? "" : "s"}]` : "";
      parts.push(`The person, to ${name}: ${cut(addressed(e.text)?.rest ?? e.text)}${pictures}`);
      others = true;
    } else if (e.type === "message" && !e.subagent && !e.parent && !e.plain) {
      parts.push(`${name}: ${cut(e.text)}`);
      others = true;
    } else if (e.type === "tool_result" && e.change) {
      const had = changed.get(e.change.path) ?? { added: 0, removed: 0 };
      changed.set(e.change.path, { added: had.added + e.change.added, removed: had.removed + e.change.removed });
    } else if (e.type === "turn_ended") {
      if (e.reason !== "completed") parts.push(`(${name}'s turn ended: ${e.reason})`);
      if (changed.size) parts.push(`(${name} changed ${files(changed)})`);
      changed.clear();
    }
  }
  if (!others) return undefined;
  let size = 0;
  let from = parts.length;
  while (from > 0 && size + parts[from - 1]!.length <= MAX_TOLD) size += parts[--from]!.length;
  const left = from ? `(${from} earlier message${from === 1 ? " is" : "s are"} left out.)\n\n` : "";
  return [
    "(wisp: you share this session and its folder with another coding agent. This happened since your last turn. Read a changed file again before you edit it.)",
    `<session>\n${left}${parts.slice(from).join("\n\n")}\n</session>`,
    "(wisp: the person's message to you:)",
  ].join("\n\n");
}

function files(changed: Map<string, { added: number; removed: number }>): string {
  const all = [...changed].map(([path, c]) => `${path} (+${c.added} -${c.removed})`);
  const more = all.length > 50 ? ` and ${all.length - 50} more` : "";
  return all.slice(0, 50).join(", ") + more;
}

const cut = (text: string) => (text.length > MAX_ONE ? `${text.slice(0, MAX_ONE)}…` : text);
