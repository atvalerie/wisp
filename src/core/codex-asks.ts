// What Codex asks a person, as wisp's questions, and the answers in Codex's words (kb/codex-asks.md).
import type { AskQuestion, CallId, Choice, QuestionAnswer } from "../protocol.ts";
import { toolTitle } from "./claude-results.ts";
import { plainCommand } from "./codex-items.ts";
import { BYPASS } from "./permission-modes.ts";
import { questionsFrom, toolAnswers } from "./questions.ts";

export const ALLOW: Choice = { id: "allow", label: "Allow", kind: "allow" };
export const ALWAYS: Choice = { id: "allow_always", label: "Always allow", kind: "allow_always" };
export const REJECT: Choice = { id: "reject", label: "Reject", kind: "reject" };

export type Approval = {
  /** The tool call it is about, undefined when Codex names none. */
  call: CallId | undefined;
  title: string;
  choices: Choice[];
  /** Codex's answer for a choice. Null when the question was withdrawn. */
  reply(choice: string | null): unknown;
};

// biome-ignore lint/suspicious/noExplicitAny: each request has its own shape, read field by field here
type Params = any;

/** The approval a request asks for, or undefined when it is not one a person can give. */
export function approvalOf(
  method: string,
  p: Params,
  cwd: string,
  mcpCall: (server: string, tool: string) => CallId | undefined,
): Approval | undefined {
  switch (method) {
    case "item/commandExecution/requestApproval":
      return commandApproval(p, cwd);
    case "item/fileChange/requestApproval":
      return {
        call: p.itemId,
        title: p.reason ? `change files: ${line(p.reason)}` : "change files",
        choices: [ALLOW, ALWAYS, REJECT],
        reply: (choice) => ({ decision: decision(choice, "acceptForSession") }),
      };
    case "item/permissions/requestApproval":
      return {
        call: p.itemId,
        title: p.reason ? `more access: ${line(p.reason)}` : `more access: ${accessOf(p.permissions)}`,
        choices: [ALLOW, ALWAYS, REJECT],
        reply(choice) {
          const given = choice === "allow" || choice === "allow_always";
          return {
            permissions: given ? granted(p.permissions) : {},
            scope: choice === "allow_always" ? "session" : "turn",
          };
        },
      };
    case "mcpServer/elicitation/request":
      return elicitation(p, mcpCall);
    default:
      return undefined;
  }
}

function commandApproval(p: Params, cwd: string): Approval {
  const offered: unknown[] = Array.isArray(p.availableDecisions)
    ? p.availableDecisions
    : ["accept", "acceptForSession"];
  // The rule Codex itself proposes comes first: it is kept, as "Always allow" is by Claude Code.
  const rule = offered.find((d) => typeof d === "object" && d !== null && "acceptWithExecpolicyAmendment" in d);
  const always = rule ?? (offered.includes("acceptForSession") ? "acceptForSession" : undefined);
  const host = p.networkApprovalContext?.host;
  const what = host ? `reach ${host}` : toolTitle("Bash", { command: plainCommand(String(p.command ?? "")) }, cwd);
  return {
    call: p.itemId,
    title: p.reason ? `${what}   ${line(p.reason)}` : what,
    choices: always ? [ALLOW, ALWAYS, REJECT] : [ALLOW, REJECT],
    reply: (choice) => ({ decision: decision(choice, always ?? "accept") }),
  };
}

/**
 * A call to a tool of the person's MCP servers is asked about as an elicitation. Any other form of a
 * server is declined, as it is under Claude Code in wisp.
 */
function elicitation(p: Params, mcpCall: (server: string, tool: string) => CallId | undefined): Approval | undefined {
  const meta = p._meta ?? {};
  if (meta.codex_approval_kind !== "mcp_tool_call") return undefined;
  const persists: unknown[] = Array.isArray(meta.persist) ? meta.persist : [meta.persist];
  const kept = ["always", "session"].find((k) => persists.includes(k));
  return {
    call: mcpCall(String(p.serverName ?? ""), String(meta.tool_name ?? "")),
    title: line(String(p.message ?? `use a tool of ${p.serverName}`)),
    choices: kept ? [ALLOW, ALWAYS, REJECT] : [ALLOW, REJECT],
    reply(choice) {
      if (choice === "allow_always" && kept) return { action: "accept", content: {}, _meta: { persist: kept } };
      if (choice === "allow" || choice === "allow_always") return { action: "accept", content: {}, _meta: null };
      return { action: choice === null ? "cancel" : "decline", content: null, _meta: null };
    },
  };
}

const decision = (choice: string | null, always: unknown) => {
  if (choice === "allow") return "accept";
  if (choice === "allow_always") return always;
  return choice === null ? "cancel" : "decline";
};

/** What a request that cannot be shown to anyone is told. */
export function declined(method: string): unknown {
  if (method === "item/permissions/requestApproval") return { permissions: {}, scope: "turn" };
  if (method === "mcpServer/elicitation/request") return { action: "decline", content: null, _meta: null };
  return { decision: "decline" };
}

/** The choice a mode picked after the turn started makes by itself: Codex takes a new mode at its next turn. */
export function choiceIn(mode: string | undefined, method: string): "allow" | "reject" | undefined {
  if (mode === BYPASS) return "allow";
  if (mode === "dontAsk") return "reject";
  if (mode === "acceptEdits" && method === "item/fileChange/requestApproval") return "allow";
  return undefined;
}

/** Codex's `request_user_input` as the agent's own questions, with the answer it takes. */
export function userInput(p: Params) {
  const asked: Params[] = Array.isArray(p.questions) ? p.questions : [];
  const questions: AskQuestion[] | undefined = questionsFrom({ questions: asked });
  return {
    questions,
    input: { questions: questions ?? [] },
    reply(answers: QuestionAnswer[] | undefined) {
      const said = answers?.map((a) => [...a.picked, ...(a.other ? [a.other] : [])]);
      return { answers: Object.fromEntries(asked.map((q, i) => [q.id, { answers: said?.[i] ?? [] }])) };
    },
    text(answers: QuestionAnswer[] | undefined) {
      return Object.entries(toolAnswers(questions ?? [], answers))
        .map(([question, answer]) => `${question}: ${answer}`)
        .join("\n");
    },
  };
}

/** What was asked for, given as it was asked: null fields are left out of a grant. */
function granted(asked: Params) {
  return {
    ...(asked?.network ? { network: asked.network } : {}),
    ...(asked?.fileSystem ? { fileSystem: asked.fileSystem } : {}),
  };
}

function accessOf(asked: Params): string {
  const files: string[] = [...(asked?.fileSystem?.write ?? []), ...(asked?.fileSystem?.read ?? [])];
  return [...files, ...(asked?.network ? ["the network"] : [])].join(", ") || "outside the sandbox";
}

const line = (text: string) => {
  const first = text.split("\n")[0]!;
  return first.length > 160 ? `${first.slice(0, 159)}…` : first;
};
