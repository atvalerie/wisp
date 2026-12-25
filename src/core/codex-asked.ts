// What Codex asks while it works: approvals, its own questions and the tools wisp gives it.
import { ANSWER_CHOICE, type AskId, type CallId, type Choice, type QuestionAnswer } from "../protocol.ts";
import { agentTools } from "./agent-tools.ts";
import { type FileToolsAround, fileTools } from "./claude-files.ts";
import { toolTitle } from "./claude-results.ts";
import { threadTools } from "./claude-threads.ts";
import { shownTool, workerDecision, workerTools } from "./claude-worker.ts";
import { contentOf, mcpNames } from "./claude-worker-mcp.ts";
import { ALLOW, ALWAYS, approvalOf, choiceIn, declined, REJECT, userInput } from "./codex-asks.ts";
import type { CodexEvents } from "./codex-events.ts";
import { contentItems, fullName, runTool, say, type WispTool } from "./codex-tools.ts";
import type { DriverContext } from "./driver.ts";
import { messageTools } from "./message-tools.ts";
import { ASK_TOOL, QUESTION_CHOICES } from "./questions.ts";

// biome-ignore lint/suspicious/noExplicitAny: each message has its own shape, read where it is handled
type Params = any;
type Settle = (choice: string | null, answers?: QuestionAnswer[]) => void;

/** Tools a subagent of Codex's own is refused: each spends an account or reaches another computer. */
const MAIN_ONLY = ["fetch_file", "start_thread", "ask_agent", "message_session"];

export type AskedAround = {
  events: CodexEvents;
  mode(): string | undefined;
  /** The mode a person chose, undefined while the Codex config's own rules stand. */
  chosenMode(): string | undefined;
  /** The turn was cancelled or the driver stopped, so nobody is asked. */
  quiet(): boolean;
  stopping(): boolean;
};

/** The answers to one Codex process, each from the mode, from a person or from the tool it calls. */
export function codexAsked(ctx: DriverContext, around: AskedAround) {
  const { events, mode } = around;
  const away = ctx.worker !== undefined;
  const asks = new Map<AskId, Settle>();
  const always = new Set<string>();
  /** Aborted at each cancel, so wisp's own tools stop too. */
  let stopTools = new AbortController();

  /** wisp's tools for one call, or their list when there is none yet. */
  function tools(call?: CallId, thread?: string): WispTool[] {
    const own: Omit<FileToolsAround, "files"> = {
      mode,
      stopped: () => stopTools.signal,
      callOf: () => call,
      ask: async (_, title, signal, always) => {
        const choice = await put(
          { call, title, choices: always ? [ALLOW, ALWAYS, REJECT] : [ALLOW, REJECT] },
          thread,
          signal,
        );
        return choice === "allow_always" ? "always" : choice === "allow";
      },
    };
    return [
      ...(ctx.worker ? workerTools(ctx.worker, (tool, input, change) => events.changes.add(tool, input, change)) : []),
      ...(ctx.files ? fileTools({ files: ctx.files, ...own }) : []),
      ...(ctx.threads ? threadTools({ threads: ctx.threads, ...own }) : []),
      ...(ctx.agents ? agentTools({ agents: ctx.agents, ...own }) : []),
      ...(ctx.messages ? messageTools({ messages: ctx.messages, ...own }) : []),
    ];
  }

  /** Puts a question to the people. Resolves with the choice, or null when it is withdrawn. */
  function put(
    q: {
      call: CallId | undefined;
      title: string;
      choices: Choice[];
      questions?: ReturnType<typeof userInput>["questions"];
    },
    thread: string | undefined,
    signal?: AbortSignal,
    answered?: (answers: Parameters<Settle>[1]) => void,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      if (around.quiet()) return resolve(null);
      const ask = crypto.randomUUID();
      if (q.call) events.asked.add(q.call);
      const settle: Settle = (choice, answers) => {
        asks.delete(ask);
        answered?.(answers);
        resolve(choice);
      };
      asks.set(ask, settle);
      signal?.addEventListener("abort", () => settle(null), { once: true });
      const subagent = events.subagentOf(thread);
      ctx.emit({
        type: "asked",
        ask,
        call: q.call ?? ask,
        title: q.title,
        choices: q.choices,
        ...(q.questions ? { questions: q.questions } : {}),
        ...(subagent ? { subagent } : {}),
      });
    });
  }

  async function asked(method: string, p: Params): Promise<unknown> {
    if (method === "item/tool/call") return callTool(p);
    if (method === "item/tool/requestUserInput") return askPerson(p);
    const approval = away ? undefined : approvalOf(method, p, ctx.cwd, (s, t) => events.openCall(`mcp__${s}__${t}`));
    if (!approval) {
      if (!/Approval$|elicitation/.test(method)) throw new Error(`wisp does not answer ${method}`);
      return declined(method);
    }
    const already = choiceIn(around.chosenMode(), method);
    if (already) return approval.reply(already);
    const title = (method === "item/fileChange/requestApproval" && events.titleOf(p.itemId)) || approval.title;
    return approval.reply(await put({ ...approval, title }, p.threadId));
  }

  /** Codex's own questions, shown as Claude Code's are. They are no item, so they get their call here. */
  async function askPerson(p: Params) {
    const { questions, input, reply, text } = userInput(p);
    if (!questions) return reply(undefined);
    const call: CallId = crypto.randomUUID();
    const subagent = events.subagentOf(p.threadId);
    const from = subagent ? { subagent } : {};
    ctx.emit({ type: "tool_call", call, name: ASK_TOOL, title: toolTitle(ASK_TOOL, input, ctx.cwd), input, ...from });
    let given: Parameters<Settle>[1];
    const choice = await put(
      { call, title: questions[0]!.question, choices: QUESTION_CHOICES, questions },
      p.threadId,
      undefined,
      (answers) => {
        given = answers;
      },
    );
    const answers = choice === ANSWER_CHOICE ? given : undefined;
    if (!around.stopping()) ctx.emit({ type: "tool_result", call, ok: choice !== null, text: text(answers), ...from });
    return reply(answers);
  }

  async function callTool(p: Params) {
    const name = String(p.tool);
    const full = fullName(name);
    if (MAIN_ONLY.includes(name) && events.subagentOf(p.threadId)) {
      return say(`A subagent cannot use ${name}: say what is needed, and the main agent does it.`);
    }
    const { worker } = ctx;
    const theirs = worker?.tools?.() ?? [];
    const ours = tools(p.callId, p.threadId);
    const own = ours.find((t) => t.name === name);
    const hands = worker && (!own || workerTools(worker).some((t) => t.name === name));
    if (hands) {
      const decided = workerDecision(full, mode(), mcpNames(theirs));
      if (decided === "deny") {
        const plan = mode() === "plan" && "Plan mode: nothing changes on the worker until the person leaves plan mode.";
        return say(plan || `This session has no tool ${name} now.`);
      }
      const strict = mode() === "dontAsk";
      if (decided === "ask" && strict) return say("This permission mode allows nothing that needs asking.");
      if (decided === "ask" && !always.has(name)) {
        const title = toolTitle(shownTool(full), p.arguments, ctx.cwd);
        const choice = await put({ call: p.callId, title, choices: [ALLOW, ALWAYS, REJECT] }, p.threadId);
        if (choice === "allow_always") always.add(name);
        else if (choice !== "allow") return say(choice ? "The user rejected this." : "The user cancelled.");
      }
      const tool = theirs.find((t) => `${t.server}__${t.name}` === name);
      if (tool) {
        const r = await worker.call("mcp_call", { server: tool.server, tool: tool.name, arguments: p.arguments ?? {} });
        return { contentItems: contentItems(contentOf(r)), success: r.ok };
      }
    }
    return runTool(ours, name, p.arguments);
  }

  /** Takes back every open question and stops the tools at work. */
  function withdraw() {
    for (const settle of [...asks.values()]) settle(null);
    stopTools.abort();
    stopTools = new AbortController();
  }

  return {
    tools,
    put,
    asked,
    withdraw,
    answer: (ask: AskId, choice: string, answers?: QuestionAnswer[]) => asks.get(ask)?.(choice, answers),
  };
}
