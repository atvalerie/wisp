import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { toolTitle } from "../../src/core/claude-results.ts";
import type { AgentChoice, Driver, DriverContext, DriverFactory, DriverOutput } from "../../src/core/driver.ts";
import type { ProfileSpec } from "../../src/core/profiles.ts";
import { QUESTION_CHOICES, toolAnswers } from "../../src/core/questions.ts";
import type {
  AskQuestion,
  Command,
  Image,
  LimitWindow,
  ModelOption,
  Option,
  QuestionAnswer,
  Usage,
} from "../../src/protocol.ts";
import { subagentScript } from "./fake-subagents.ts";

export const USAGE: Usage = { input: 3, output: 5, cacheRead: 100, cacheWrite: 0, costUsd: 0.001, durationMs: 20 };
export const MODELS: ModelOption[] = [
  { id: "fake-1", name: "Fake 1", description: "The default", efforts: ["low", "high"] },
  { id: "fake-2", name: "Fake 2", description: "Takes no effort", efforts: [] },
  { id: "fast", name: "Fast", description: "An alias", efforts: [], resolved: "fake-3" },
];

/** The plan the `planned` script asks to leave plan mode with. */
export const PLAN = "# Plan\n\n1. Write `a.txt` with the word hi.\n";

/** Two questions as AskUserQuestion gives them: one answer, then several. */
export const FAKE_QUESTIONS: AskQuestion[] = [
  {
    question: "Which colour do you prefer?",
    header: "Colour",
    options: [
      { label: "Blue", description: "calm and cool" },
      { label: "Red", description: "loud and warm" },
    ],
    multiSelect: false,
  },
  {
    question: "Which sizes should ship?",
    header: "Sizes",
    options: [
      { label: "Small", description: "phones" },
      { label: "Medium", description: "tablets" },
      { label: "Large", description: "desktops" },
    ],
    multiSelect: true,
  },
];

const CHOICES = [
  { id: "allow", label: "Allow", kind: "allow" },
  { id: "allow_always", label: "Always allow", kind: "allow_always" },
  { id: "reject", label: "Reject", kind: "reject" },
] as const;
export const MODES: Option[] = [
  { id: "default", name: "Ask", description: "Asks" },
  { id: "plan", name: "Plan", description: "Plans" },
  { id: "auto", name: "Auto", description: "A classifier decides" },
  { id: "bypassPermissions", name: "Yolo", description: "Never asks, allows everything" },
];

export const COMMANDS: Command[] = [
  { name: "compact", description: "Shortens the conversation" },
  { name: "review", description: "Reviews a change", argumentHint: "<pr>" },
];

export const LIMITS: LimitWindow[] = [
  { name: "five_hour", usedPercent: 28, resetsAt: 1796946000000 },
  { name: "seven_day", usedPercent: 34, resetsAt: 1797213600000 },
];

/**
 * Scripted by the prompt's text:
 * `hello` streams "Hello" in two deltas. `write` asks to write hello.txt and obeys the answer.
 * `nested` runs a subagent tool. `hang` streams then waits for cancel. `die` dies mid-turn. `count N` says
 * N messages. `image` returns a PNG from a tool. `context` reports context use. `limits` reports limits.
 * `denied` has a tool call refused by a rule. `refuse` ends refused, as a model's refusal does. `titled X` answers and then suggests the title X.
 * `planned` asks to leave plan mode with `PLAN` as Claude Code does: approved, it switches to
 * `default` and carries on. Rejected, it stays in plan. `compact` compacts as `/compact` does.
 * `cached N SIZE` fills SIZE tokens of context (150k) and says its cache lives N ms (300).
 * `/compact` is `compact`. `heavy` fails on its profile's limit when the profile's name starts with `full`, else says
 * which profile it ran on. Moving to a profile named `empty...` cannot carry the conversation.
 * `spend N` reports N million input tokens spent while running, then waits for cancel.
 * `growing` reports its context twice during the turn, the first size twice over.
 * `edit` edits b.txt, and writes a.txt in the driver's first turn, with changes as Claude Code reports them.
 * `background` starts a subagent that answers after the turn, then starts a turn of its own.
 * `work TOOL {json}` runs one tool on the session's worker and says its answer as JSON.
 * `run` runs a command that ends once a prompt is given to the turn (`steer`), then takes what it
 * was given, answering each with "heard <text>", as Claude Code does after a tool call. `run hold`
 * runs it until cancel. A cancel gives back what was given and not taken. Only `run` takes `steer`.
 * `agents...` script subagents as the Claude driver reports them: see fake-subagents.ts.
 * `put NAME TEXT` writes TEXT into the file NAME of the session's folder.
 * Each turn ends with its point in the conversation, `t` and the driver's turn number. A driver
 * told to fork goes on in the conversation `<resume>@<fork>`.
 * It starts on the chosen model and mode, `fake-1` and `default` when none was chosen, reports
 * the model as the backend resolves it, and refuses a model or effort that `MODELS` does not list.
 */
export function fakeDriver(ctx: DriverContext): Driver & {
  stopped: boolean;
  ctx: DriverContext;
  configured: AgentChoice[];
  chosen: AgentChoice;
  images: Image[];
  texts: string[];
  steered: string[];
  readonly spec: ProfileSpec | undefined;
} {
  let started = false;
  let turn = 0;
  let onAnswer: ((choice: string, answers?: QuestionAnswer[]) => void) | undefined;
  let onCancel: (() => void) | undefined;
  /** Prompts given to a `run` turn and not taken yet. Undefined while no `run` tool call runs. */
  let handed: { queued: string; text: string }[] | undefined;
  let onGiven: (() => void) | undefined;
  const chosen: AgentChoice = { ...ctx.chosen };
  const conversation = ctx.fork ? `${ctx.resume}@${ctx.fork}` : `fake-${ctx.session}`;
  const emit = (out: DriverOutput) => {
    if (!driver.stopped) ctx.emit(out);
  };
  const end = (reason: "completed" | "cancelled" | "refused") => {
    onCancel = undefined;
    onAnswer = undefined;
    handed = undefined;
    emit({ type: "conversation_point", conversation, at: `t${turn}` });
    emit({ type: "turn_ended", reason, usage: USAGE });
    emit({ type: "agent_state", state: "ready" });
  };

  async function play(given: string, n: number) {
    // The script word follows the notes a session gives its agent, or the head of another session's message.
    const text = given
      .replace(/^<session-notes>[\s\S]*?<\/session-notes>\n\n/, "")
      .replace(/^\[wisp: a message from session [^\n]*\]\n\n/, "");
    await tick();
    if (!started) {
      started = true;
      emit({ type: "agent_state", state: "starting" });
      ctx.remember(conversation);
      const model = MODELS.find((m) => m.id === (chosen.model ?? "fake-1"));
      emit({ type: "agent_model", model: model?.resolved ?? model?.id ?? "fake-1" });
      emit({ type: "agent_mode", mode: chosen.mode ?? "default" });
      await tick();
    }
    emit({ type: "agent_state", state: "working" });
    onCancel = () => end("cancelled");
    const [word, arg] = text.trim().split(/\s+/);
    switch (word) {
      case "hello":
        emit({ type: "delta", id: `m${n}`, kind: "message", text: "Hel" });
        await tick();
        emit({ type: "delta", id: `m${n}`, kind: "message", text: "lo" });
        await tick();
        emit({ type: "message", id: `m${n}`, text: "Hello" });
        return end("completed");
      // The agent's own questions, as AskUserQuestion asks them: answered, they come back by question.
      case "question": {
        const call = `u${n}`;
        const input = { questions: FAKE_QUESTIONS };
        emit({
          type: "tool_call",
          call,
          name: "AskUserQuestion",
          title: toolTitle("AskUserQuestion", input, ""),
          input,
        });
        onAnswer = (choice, answers) => {
          onAnswer = undefined;
          const said = toolAnswers(FAKE_QUESTIONS, choice === "answer" ? answers : undefined);
          emit({ type: "tool_result", call, ok: true, text: JSON.stringify(said) });
          emit({ type: "message", id: `m${n}`, text: Object.values(said).join(" and ") });
          end("completed");
        };
        emit({
          type: "asked",
          ask: `q${n}`,
          call,
          title: FAKE_QUESTIONS[0]!.question,
          choices: [...QUESTION_CHOICES],
          questions: FAKE_QUESTIONS,
        });
        return;
      }
      case "write": {
        const call = `c${n}`;
        emit({ type: "tool_call", call, name: "Write", title: "Write hello.txt", input: { file_path: "hello.txt" } });
        onAnswer = (choice) => {
          onAnswer = undefined;
          const ok = choice !== "reject";
          emit({ type: "tool_result", call, ok, text: ok ? "wrote hello.txt" : "rejected" });
          emit({ type: "message", id: `m${n}`, text: ok ? "Done." : "Not written." });
          end("completed");
        };
        emit({
          type: "asked",
          ask: `q${n}`,
          call,
          title: "Write hello.txt",
          choices: [...CHOICES],
        });
        return;
      }
      case "nested": {
        const call = `t${n}`;
        emit({ type: "tool_call", call, name: "Agent", title: "Agent: look around", input: {} });
        emit({ type: "thinking", id: `k${n}`, text: "hmm", parent: call });
        emit({ type: "delta", id: `s${n}`, kind: "message", text: "found ", parent: call });
        await tick();
        emit({ type: "delta", id: `s${n}`, kind: "message", text: "it", parent: call });
        emit({ type: "message", id: `s${n}`, text: "found it", parent: call });
        emit({ type: "tool_result", call, ok: true, text: "found it" });
        emit({ type: "message", id: `m${n}`, text: "It is there." });
        return end("completed");
      }
      case "put":
        writeFileSync(join(ctx.cwd, arg ?? "put.txt"), text.trim().split(/\s+/).slice(2).join(" "));
        return end("completed");
      case "count":
        for (let i = 0; i < Number(arg); i++) {
          emit({ type: "message", id: `m${n}.${i}`, text: String(i) });
          if (i % 7 === 0) await tick();
        }
        return end("completed");
      case "image": {
        const call = `c${n}`;
        emit({ type: "tool_call", call, name: "Read", title: "Read dot.png", input: { file_path: "dot.png" } });
        mkdirSync(ctx.blobs, { recursive: true });
        const path = join(ctx.blobs, `${call}-0.png`);
        writeFileSync(path, tinyPng());
        emit({
          type: "tool_result",
          call,
          ok: true,
          text: "",
          images: [{ path, mime: "image/png", width: 2, height: 2 }],
        });
        return end("completed");
      }
      case "denied": {
        const call = `c${n}`;
        emit({
          type: "tool_call",
          call,
          name: "Bash",
          title: "Bash: rm -rf build",
          input: { command: "rm -rf build" },
        });
        emit({
          type: "tool_result",
          call,
          ok: false,
          text: "Permission to use Bash has been denied.",
          denied: { reason: "Bash(rm:*) is denied" },
        });
        return end("completed");
      }
      case "titled":
        emit({ type: "message", id: `m${n}`, text: "Sure." });
        end("completed");
        return emit({ type: "title", title: text.trim().split(/\s+/).slice(1).join(" ") });
      case "heavy": {
        const profile = chosen.profile ?? "default";
        if (profile.startsWith("full")) {
          emit({
            type: "limit_status",
            rejected: true,
            resetsAt: profile === "full-a" ? 1796985600000 : 1797000000000,
          });
          onCancel = undefined;
          emit({ type: "turn_ended", reason: "failed", message: "You've hit your limit" });
          return emit({ type: "agent_state", state: "ready" });
        }
        emit({ type: "message", id: `m${n}`, text: `Done on ${profile}` });
        return end("completed");
      }
      case "growing":
        emit({ type: "agent_context", usedTokens: 21000, windowTokens: 1000000 });
        emit({ type: "message", id: `m${n}`, text: "First." });
        emit({ type: "agent_context", usedTokens: 21000, windowTokens: 1000000 });
        emit({ type: "agent_context", usedTokens: 23500, windowTokens: 1000000 });
        emit({ type: "message", id: `n${n}`, text: "Second." });
        return end("completed");
      case "context":
        emit({ type: "message", id: `m${n}`, text: "Measured." });
        onCancel = undefined;
        emit({ type: "turn_ended", reason: "completed", usage: USAGE });
        emit({ type: "agent_context", usedTokens: 20744, windowTokens: 1000000 });
        return emit({ type: "agent_state", state: "ready" });
      case "planned": {
        const call = `p${n}`;
        emit({
          type: "tool_call",
          call,
          name: "ExitPlanMode",
          title: "ExitPlanMode",
          input: { plan: PLAN, planFilePath: "/plans/fake.md" },
        });
        onAnswer = (choice) => {
          onAnswer = undefined;
          if (choice === "reject") {
            emit({ type: "tool_result", call, ok: false, text: "The user rejected this." });
            return end("completed");
          }
          emit({ type: "agent_mode", mode: "default" });
          emit({ type: "tool_result", call, ok: true, text: "User has approved your plan. You can now start coding." });
          emit({ type: "message", id: `m${n}`, text: "Done as planned." });
          end("completed");
        };
        emit({ type: "asked", ask: `q${n}`, call, title: "ExitPlanMode", choices: [...CHOICES] });
        return;
      }
      // Lines far wider than a phone: a page must scroll them inside themselves, never sideways.
      case "wide": {
        const long = "const parsed = tokens.map((token) => normalise(token, { keepWhitespace: false, strict: true }));";
        const title = "Edit src/parser/expressions/binary-operators/precedence-climbing.ts";
        emit({ type: "tool_call", call: `x${n}`, name: "Edit", title, input: { file_path: "precedence.ts" } });
        emit({
          type: "tool_result",
          call: `x${n}`,
          ok: true,
          text: "edited",
          change: {
            path: "precedence.ts",
            added: 2,
            removed: 1,
            hunks: [
              {
                oldStart: 10,
                oldLines: 3,
                newStart: 10,
                newLines: 4,
                lines: [` ${long}`, `-${long}`, `+${long}`, `+${long} // again`],
              },
            ],
          },
        });
        emit({ type: "message", id: `m${n}`, text: `Changed:\n\n\`\`\`ts\n${long}\n\`\`\`` });
        return end("completed");
      }
      case "edit": {
        const hunk = {
          oldStart: 1,
          oldLines: 5,
          newStart: 1,
          newLines: 6,
          lines: [" one", " two", "-three", "+THREE", "+3", " four", " five"],
        };
        emit({ type: "tool_call", call: `e${n}`, name: "Edit", title: "Edit b.txt", input: { file_path: "b.txt" } });
        emit({
          type: "tool_result",
          call: `e${n}`,
          ok: true,
          text: "edited",
          change: { path: "b.txt", added: 2, removed: 1, hunks: [hunk] },
        });
        if (n === 1) {
          const lines = ["+alpha", "+beta", "+gamma"];
          emit({
            type: "tool_call",
            call: `w${n}`,
            name: "Write",
            title: "Write a.txt",
            input: { file_path: "a.txt" },
          });
          emit({
            type: "tool_result",
            call: `w${n}`,
            ok: true,
            text: "written",
            change: {
              path: "a.txt",
              added: 3,
              removed: 0,
              hunks: [{ oldStart: 0, oldLines: 0, newStart: 1, newLines: 3, lines }],
            },
          });
        }
        return end("completed");
      }
      case "cached":
        // A turn that filled 150k of context and wrote a cache that lives N ms.
        emit({
          type: "agent_context",
          usedTokens: Number(text.trim().split(/\s+/)[2] ?? 150_000),
          windowTokens: 200_000,
        });
        emit({ type: "cache_ttl", ms: Number(arg ?? 300) });
        emit({ type: "message", id: `m${n}`, text: "Cached." });
        return end("completed");
      case "compact":
      case "/compact":
        emit({ type: "compacted", auto: false, tokensBefore: 25652, tokensAfter: 7099 });
        onCancel = undefined;
        emit({ type: "turn_ended", reason: "completed", usage: USAGE });
        emit({ type: "agent_context", usedTokens: 21763, windowTokens: 1000000, compactAt: 967000 });
        return emit({ type: "agent_state", state: "ready" });
      case "background": {
        const call = `b${n}`;
        emit({ type: "tool_call", call, name: "Agent", title: "Agent: count", input: { description: "count" } });
        emit({ type: "tool_result", call, ok: true, text: "Async agent launched successfully." });
        end("completed");
        await tick();
        emit({ type: "message", id: `s${n}`, text: "3", parent: call });
        await tick();
        emit({ type: "woke", text: "Background task done: count" });
        emit({ type: "agent_state", state: "working" });
        emit({ type: "message", id: `w${n}`, text: "It counted 3." });
        return end("completed");
      }
      case "limits":
        emit({ type: "limits", windows: LIMITS });
        return end("completed");
      case "refuse":
        emit({ type: "message", id: `m${n}`, text: "I can't help with that." });
        return end("refused");
      case "die":
        emit({ type: "delta", id: `m${n}`, kind: "message", text: "about to" });
        await tick();
        started = false;
        onCancel = undefined;
        emit({ type: "turn_ended", reason: "failed", message: "fake process died" });
        emit({ type: "agent_state", state: "failed", message: "fake process died" });
        return;
      case "hang":
        emit({ type: "delta", id: `m${n}`, kind: "message", text: "thinking forever" });
        return;
      case "run": {
        const call = `r${n}`;
        handed = [];
        emit({ type: "tool_call", call, name: "Bash", title: "Bash: make", input: { command: "make" } });
        onCancel = () => {
          for (const { queued } of handed ?? []) emit({ type: "unsteered", queued });
          end("cancelled");
        };
        if (arg === "hold") return;
        await new Promise<void>((r) => {
          onGiven = r;
        });
        onGiven = undefined;
        await tick();
        if (!handed) return;
        emit({ type: "tool_result", call, ok: true, text: "made" });
        const taken = handed;
        handed = undefined;
        taken.forEach(({ queued, text }, i) => {
          emit({ type: "steered", queued });
          emit({ type: "message", id: `m${n}.${i}`, text: `heard ${text}` });
        });
        return end("completed");
      }
      case "spend":
        // Spends a million input tokens per message while it runs, then waits like `hang`.
        for (let i = 0; i < Number(arg ?? 3); i++) {
          emit({ type: "turn_tokens", input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0 });
          await tick();
        }
        emit({ type: "delta", id: `m${n}`, kind: "message", text: "spending" });
        return;
      case "work": {
        let result: unknown = { ok: false, text: "no worker" };
        if (ctx.worker) {
          const input = JSON.parse(text.trim().replace(/^\S+\s+\S+\s*/, "") || "{}");
          result = await ctx.worker.call(arg as never, input);
        }
        emit({ type: "message", id: `m${n}`, text: JSON.stringify(result) });
        return end("completed");
      }
    }
    const io = {
      emit,
      tick,
      end,
      onAnswer: (f?: (c: string) => void) => {
        onAnswer = f;
      },
      onCancel: (f?: () => void) => {
        onCancel = f;
      },
    };
    await subagentScript(word ?? "", text.trim().split(/\s+/).slice(1), n, io);
  }

  const driver = {
    ctx,
    get spec() {
      return ctx.profileSpec?.(chosen.profile ?? "default");
    },
    stopped: false,
    images: [] as Image[],
    configured: [] as AgentChoice[],
    /** Each prompt's text as the driver got it. */
    texts: [] as string[],
    /** What it starts on: the context's choice, then every change since. */
    chosen,
    prompt(text: string, images?: Image[]) {
      driver.texts.push(text);
      if (images?.length) driver.images.push(...images);
      turn++;
      void play(text, turn);
    },
    /** What `steer` was given, in order, as the driver got it. */
    steered: [] as string[],
    steer(queued: string, text: string) {
      if (!handed) return false;
      handed.push({ queued, text });
      driver.steered.push(text);
      onGiven?.();
      return true;
    },
    async withdraw(queued: string) {
      await tick();
      const at = handed?.findIndex((g) => g.queued === queued) ?? -1;
      if (at < 0) return false;
      handed!.splice(at, 1);
      return true;
    },
    answer(_ask: string, choice: string, answers?: QuestionAnswer[]) {
      onAnswer?.(choice, answers);
    },
    cancel() {
      const cancel = onCancel;
      setTimeout(() => cancel?.(), 1);
    },
    async options() {
      await tick();
      return { models: MODELS, modes: MODES, commands: COMMANDS };
    },
    async configure(change: AgentChoice) {
      await tick();
      const model = MODELS.find((m) => m.id === (change.model ?? chosen.model ?? "fake-1"));
      if (!model) throw new Error(`no model ${change.model}`);
      if (change.effort != null && !model.efforts.includes(change.effort)) {
        throw new Error(`${model.id} has no effort ${change.effort}`);
      }
      if (change.mode !== undefined && !MODES.some((m) => m.id === change.mode)) {
        throw new Error(`no mode ${change.mode}`);
      }
      if (change.profile?.startsWith("empty")) emit({ type: "fresh", reason: "nothing to carry in the fake" });
      Object.assign(chosen, change);
      driver.configured.push(change);
      return change;
    },
    async stop() {
      driver.stopped = true;
    },
  };
  return driver;
}

export function fakeFactory(): DriverFactory & { drivers: ReturnType<typeof fakeDriver>[] } {
  const drivers: ReturnType<typeof fakeDriver>[] = [];
  const factory = (_backend: string, ctx: DriverContext) => {
    const driver = fakeDriver(ctx);
    drivers.push(driver);
    return driver;
  };
  return Object.assign(factory, { drivers });
}

function tick(): Promise<void> {
  return new Promise((r) => setTimeout(r, 1));
}

/** A valid 2×2 RGB PNG: red, green / blue, white. */
export function tinyPng(): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(4 + body.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(Bun.hash.crc32(body), 4 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(2, 0);
  header.writeUInt32BE(2, 4);
  header[8] = 8;
  header[9] = 2;
  const rows = Buffer.from([0, 255, 0, 0, 0, 255, 0, 0, 0, 0, 255, 255, 255, 255]);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
