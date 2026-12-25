import { type Item, inner, type Turn } from "../client/transcript.ts";
import type { SessionId } from "../protocol.ts";
import type { Action } from "./defaults.ts";
import { codeBlocks } from "./markdown.ts";
import { openView, type SessionView, type State } from "./state.ts";

/** What a right-click or an action applies to. */
export type Target =
  | { kind: "tool"; call: string }
  | { kind: "message"; id: string; code?: number }
  | { kind: "prompt"; seq: number }
  | { kind: "session"; session: SessionId }
  | { kind: "queued"; queued: string; text: string }
  | { kind: "image"; path: string }
  | { kind: "setting"; text: string }
  | { kind: "elsewhere" };

type Tool = Item & { kind: "tool" };
type Message = Extract<Item, { kind: "message" | "thinking" }>;

function walk(items: Item[], visit: (item: Item) => void) {
  for (const item of items) {
    visit(item);
    walk(inner(item), visit);
  }
}

export function findTool(view: SessionView | undefined, call: string): Tool | undefined {
  let found: Tool | undefined;
  for (const turn of view?.transcript.turns ?? []) {
    walk(turn.items, (i) => {
      if (i.kind === "tool" && i.call === call) found = i;
    });
  }
  return found;
}

export function findMessage(view: SessionView | undefined, id: string): Message | undefined {
  let found: Message | undefined;
  for (const turn of view?.transcript.turns ?? []) {
    walk(turn.items, (i) => {
      if (i.kind === "message" && i.id === id) found = i;
    });
  }
  return found;
}

export function findTurn(view: SessionView | undefined, seq: number): Turn | undefined {
  return view?.transcript.turns.find((t) => t.seq === seq);
}

/** A prompt's text by its event: one that started a turn, or one the agent took during it. */
export function promptText(view: SessionView | undefined, seq: number): string | undefined {
  const turn = findTurn(view, seq);
  if (turn) return turn.prompt;
  for (const t of view?.transcript.turns ?? []) {
    for (const i of t.items) if (i.kind === "prompt" && i.seq === seq) return i.text;
  }
  return undefined;
}

/** What a key press acts on when there is no pointer: the last tool call, message or code block. */
export function current(state: State, action: Action): Target {
  const view = openView(state);
  if (
    action === "rename" ||
    action === "archive" ||
    action === "unarchive" ||
    action === "deleteSession" ||
    action === "copyId"
  ) {
    return state.open ? { kind: "session", session: state.open } : { kind: "elsewhere" };
  }
  let tool: Tool | undefined;
  let message: Message | undefined;
  for (const turn of view?.transcript.turns ?? []) {
    walk(turn.items, (i) => {
      if (i.kind === "tool") tool = i;
      if (i.kind === "message") message = i;
    });
  }
  if (action === "copyText" || action === "copyCode") {
    if (!message) return { kind: "elsewhere" };
    const blocks = codeBlocks(message.text).length;
    return { kind: "message", id: message.id, ...(action === "copyCode" && blocks ? { code: blocks - 1 } : {}) };
  }
  return tool ? { kind: "tool", call: tool.call } : { kind: "elsewhere" };
}

const input = (tool: Tool) =>
  typeof tool.input === "object" && tool.input !== null ? (tool.input as Record<string, unknown>) : {};

/** The command for Bash, a path for file tools, otherwise the input as JSON. */
export function inputText(tool: Tool): { text: string; what: "command" | "path" | "input" } {
  const i = input(tool);
  if (typeof i.command === "string") return { text: i.command, what: "command" };
  for (const key of ["file_path", "notebook_path", "path"]) {
    if (typeof i[key] === "string") return { text: i[key] as string, what: "path" };
  }
  return { text: JSON.stringify(tool.input, null, 2) ?? "", what: "input" };
}

/** The text a copy action takes from a target, or undefined when there is none. */
export function copyText(state: State, action: Action, target: Target): string | undefined {
  const view = openView(state);
  if (target.kind === "tool") {
    const tool = findTool(view, target.call);
    if (!tool) return undefined;
    if (action === "copyInput") return inputText(tool).text;
    if (action === "copyOutput") return tool.result?.text;
    return undefined;
  }
  if (target.kind === "message") {
    const message = findMessage(view, target.id);
    if (!message) return undefined;
    if (action === "copyCode") return target.code === undefined ? undefined : codeBlocks(message.text)[target.code];
    return action === "copyText" ? message.text : undefined;
  }
  if (target.kind === "prompt" && action === "copyText") return promptText(view, target.seq);
  if (target.kind === "image" && action === "copyPath") return target.path;
  if (target.kind === "setting" && action === "copyText") return target.text;
  if (target.kind === "session" && action === "copyId") return target.session;
  return undefined;
}
