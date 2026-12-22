// The prompt: the list over it as it is typed, and its keys, as in the terminal.
import { mentionable } from "../client/accounts.ts";
import { type CommandDeps, runCommand } from "./commands.ts";
import { filtered, slashRows, wanted, withMention } from "./complete.ts";
import { actionOf, chordOf } from "./keys.ts";
import { running } from "./state.ts";

export type PromptDeps = CommandDeps & {
  prompt: HTMLTextAreaElement;
  send: () => unknown;
  cancel: () => unknown;
};

export function startPrompt(d: PromptDeps) {
  const { state, link, prompt, changed } = d;

  /** The question waiting at the end of the open session, if any. */
  function openQuestion() {
    return [...document.querySelectorAll<HTMLElement>("#turns .question:not(.settled)")].at(-1);
  }

  /** The list over the prompt, kept as the prompt's text says. */
  async function complete() {
    const want = wanted(state, prompt.value, prompt.selectionStart ?? prompt.value.length);
    if (!want) {
      if (state.completion) {
        state.completion = undefined;
        changed();
      }
      return;
    }
    if (want.kind === "slash") {
      if (!state.options && state.open) void openOptions();
      const rows = filtered(slashRows(state), want.query);
      const was = state.completion;
      const selected = was?.kind === "slash" && was.query === want.query ? was.selected : 0;
      state.completion = {
        kind: "slash",
        query: want.query,
        rows,
        selected: Math.min(selected, Math.max(0, rows.length - 1)),
      };
      changed();
      return;
    }
    if (state.completion?.kind === "files" && state.completion.query === want.query) return;
    const asked = state.open!;
    // Only the first word of a prompt addresses an agent.
    const agents = want.first ? mentionable(state.profiles, want.query) : [];
    state.completion = {
      kind: "files",
      query: want.query,
      rows: agents.length || state.completion?.kind !== "files" ? agents : state.completion.rows,
      selected: 0,
    };
    changed();
    const got = await link.request({ type: "list_files", session: asked, query: want.query, limit: 50 });
    if (state.completion?.kind !== "files" || state.completion.query !== want.query || state.open !== asked) return;
    state.completion = {
      kind: "files",
      query: want.query,
      rows: [...agents, ...(got?.files ?? []).map((f) => ({ id: f.path, label: f.path, dir: f.dir }))],
      selected: 0,
    };
    changed();
  }

  async function openOptions() {
    const open = state.open;
    const got = await link.request({ type: "agent_options", session: open! });
    if (!got || state.open !== open || state.options) return;
    state.options = { models: got.models, modes: got.modes, profiles: got.profiles, commands: got.commands };
    void complete();
  }

  /** Picks row `i` of the list: a command runs or goes into the prompt, a file goes in as `@path`. */
  async function choose(i: number) {
    const c = state.completion;
    const row = c?.rows[i];
    if (!c || !row) return;
    state.completion = undefined;
    if (c.kind === "files") {
      const put = withMention(prompt.value, prompt.selectionStart ?? prompt.value.length, row);
      if (put) {
        prompt.value = put.text;
        prompt.setSelectionRange(put.cursor, put.cursor);
        state.draft = put.text;
      }
      prompt.focus();
      if (row.dir) void complete();
      changed();
      return;
    }
    prompt.value = "";
    state.draft = "";
    if (await runCommand(d, row.id)) {
      if (state.renaming) requestAnimationFrame(() => document.getElementById("retitle")?.focus());
      return;
    }
    prompt.value = `${row.id} `;
    state.draft = prompt.value;
    prompt.focus();
    changed();
  }

  prompt.addEventListener("keydown", (e) => {
    const chord = chordOf(e);
    const c = state.completion;
    if (c && (chord === "up" || chord === "down") && c.rows.length) {
      e.preventDefault();
      c.selected = (c.selected + (chord === "up" ? -1 : 1) + c.rows.length) % c.rows.length;
      changed();
      return;
    }
    if (c && (chord === "enter" || chord === "tab") && c.rows.length) {
      e.preventDefault();
      void choose(c.selected);
      return;
    }
    if (c && chord === "escape") {
      e.preventDefault();
      state.dismissed = prompt.value;
      state.completion = undefined;
      changed();
      return;
    }
    const ask = prompt.value ? undefined : openQuestion();
    const answer = ask ? actionOf(chord) : undefined;
    if (ask && answer?.startsWith("answer")) {
      const kind = { answerAllow: "allow", answerAlways: "allow_always", answerReject: "reject" }[answer as string];
      const choice = ask.querySelector<HTMLElement>(`.choice.${kind}`);
      if (choice) {
        e.preventDefault();
        choice.click();
        return;
      }
    }
    // Enter sends where there is a keyboard, as in the terminal. On a touch screen it is a new line.
    const send =
      (e.key === "Enter" && (e.ctrlKey || e.metaKey)) ||
      (chord === "enter" && !e.isComposing && matchMedia("(pointer: fine)").matches);
    if (send) {
      e.preventDefault();
      void d.send();
    } else if (chord === "escape" && running(state)) {
      e.preventDefault();
      void d.cancel();
    }
  });
  prompt.addEventListener("click", () => void complete());
  prompt.addEventListener("click", () => void complete());
  return { complete, choose };
}
