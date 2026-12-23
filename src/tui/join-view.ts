import { linkText } from "../client/session-link.ts";
import { decodeTicket } from "../wire/pairing.ts";
import * as ed from "./editor.ts";
import { fieldView } from "./field.ts";
import type { Grid, Line } from "./grid.ts";
import type { Input, Key } from "./keys.ts";
import { truncate } from "./text.ts";
import { logoText } from "./views/launch.ts";

export type JoinChoice = "join" | "local" | "quit";

export type JoinView = {
  /** The first-run screen, with no client behind it. Otherwise /join inside the client. */
  alone: boolean;
  selected: JoinChoice;
  step: "choose" | "ticket" | "pairing";
  editor: ed.Editor;
  error?: string;
  cwd: string;
  /** This wisp's commit, under the name on the first-run screen. */
  version?: string;
};

export type JoinOutcome = { kind: "pair"; ticket: string } | { kind: "local" } | { kind: "quit" } | { kind: "close" };

export const joinView = (alone: boolean, cwd: string): JoinView => ({
  alone,
  selected: "join",
  step: "choose",
  editor: ed.emptyEditor(),
  cwd,
});

function choices(v: JoinView): JoinChoice[] {
  return v.alone ? ["join", "local", "quit"] : ["join"];
}

export function ticketProblem(text: string): string | undefined {
  if (!text) return "an invite starts with wisp1:";
  if (linkText(text)) return undefined;
  return decodeTicket(text) ? undefined : "not an invite or a link: an invite starts with wisp1:";
}

/** A key or a paste on the view. What it asks of the caller, when it asks something. */
export function joinInput(v: JoinView, input: Input): JoinOutcome | undefined {
  if (input.type === "paste") {
    if (v.step === "choose") {
      v.step = "ticket";
      v.selected = "join";
    }
    if (v.step === "ticket") {
      v.editor = ed.insert(v.editor, input.text.replace(/\s+/g, ""));
      v.error = undefined;
    }
    return undefined;
  }
  if (input.type !== "key") return undefined;
  const key: Key = input.key;
  if (key.ctrl && key.name === "c") return v.alone ? { kind: "quit" } : { kind: "close" };
  if (v.step === "pairing") return undefined;
  if (v.step === "ticket") {
    if (key.name === "escape") {
      v.step = "choose";
      v.error = undefined;
      return undefined;
    }
    if (key.name === "enter") {
      const ticket = v.editor.text.trim();
      v.error = ticketProblem(ticket);
      if (v.error) return undefined;
      v.step = "pairing";
      return { kind: "pair", ticket };
    }
    const moves: Record<string, (e: ed.Editor) => ed.Editor> = {
      backspace: ed.backspace,
      delete: ed.del,
      left: ed.left,
      right: ed.right,
      home: ed.lineStart,
      end: ed.lineEnd,
    };
    const move = !key.ctrl && !key.alt ? moves[key.name] : undefined;
    if (move) v.editor = move(v.editor);
    else if (key.text && !key.ctrl && !key.alt) v.editor = ed.insert(v.editor, key.text.trim());
    return undefined;
  }
  const list = choices(v);
  const at = Math.max(0, list.indexOf(v.selected));
  if (key.name === "up" || key.name === "down") {
    v.selected = list[(at + (key.name === "up" ? list.length - 1 : 1)) % list.length]!;
  } else if (key.name === "escape" && !v.alone) {
    return { kind: "close" };
  } else if (key.name === "enter" && v.selected === "join") {
    v.step = "ticket";
  } else if (key.name === "enter") {
    return { kind: v.selected === "local" ? "local" : "quit" };
  }
  return undefined;
}

/** The pairing failed: why, on the screen, with the invite kept for another try. */
export function joinFailed(v: JoinView, why: string) {
  v.step = "ticket";
  v.error = why;
}

const LABELS: Record<JoinChoice, string> = {
  join: "Join with an invite or link",
  local: "Run agents on this machine",
  quit: "Quit",
};

export function joinLines(
  v: JoinView,
  width: number,
): { lines: { line: Line; selected?: boolean; cursor?: number }[]; hint: string } {
  const plain = (text: string, fg = "textDim") => ({
    line: [{ text: truncate(text, width, "…"), style: { fg } }] as Line,
  });
  const title = { line: [{ text: "wisp", style: { fg: "accent", bold: true } }] as Line };
  const lines: { line: Line; selected?: boolean; cursor?: number }[] = [
    title,
    ...(v.version ? [plain(v.version, "textMute")] : []),
    plain("Coding agents on this computer or on one that invites you."),
    { line: [] },
  ];
  for (const c of choices(v)) {
    lines.push({
      line: [{ text: `  ${LABELS[c]}`, style: { fg: "text" } }],
      selected: v.selected === c && v.step === "choose",
    });
    if (c !== "join" || v.step === "choose") continue;
    if (v.step === "ticket") {
      const field = fieldView(v.editor, Math.max(8, width - 7), "…");
      lines.push({
        line: [
          { text: "    › ", style: { fg: "accent" } },
          ...(v.editor.text ? field.spans : [{ text: "paste the invite or link here", style: { fg: "textMute" } }]),
        ],
        cursor: 6 + field.cursor,
      });
    }
    if (v.step === "pairing") lines.push(plain("    joining", "textMute"));
    if (v.error) lines.push(plain(`    ${v.error}`, "warn"));
  }
  let hint = `enter - choose${v.alone ? "   ctrl+c - quit" : "   escape - back"}`;
  if (v.step === "ticket") hint = "enter - join   escape - back";
  else if (v.step === "pairing") hint = "";
  return { lines, hint };
}

/** Draws the view in `pane`, its hint on the last row. */
export function drawJoin(
  v: JoinView,
  grid: Grid,
  pane: { x: number; y: number; width: number; height: number },
  note?: { text: string; role: string },
) {
  const { lines, hint } = joinLines(v, pane.width);
  // The first-run screen opens with the logo, as the launch screen does, when the rows allow it.
  const logo = logoText();
  if (v.alone && lines.length + logo.length + 3 <= pane.height)
    lines.unshift(...logo.map((text) => ({ line: [{ text, style: { fg: "accent" } }] as Line })));
  if (note && !v.alone) {
    lines.push({ line: [] }, { line: [{ text: truncate(note.text, pane.width, "…"), style: { fg: note.role } }] });
  }
  lines.slice(0, pane.height - 1).forEach((l, i) => {
    const y = pane.y + i;
    if (l.selected) {
      grid.fill(pane.x, y, pane.width, 1, { fg: "onAccent", bg: "accent" });
      grid.line(
        pane.x,
        y,
        l.line.map((s) => ({ text: s.text, style: { ...s.style, fg: "onAccent", bg: "accent" } })),
        pane.x + pane.width,
      );
    } else {
      grid.line(pane.x, y, l.line, pane.x + pane.width);
    }
    if (l.cursor !== undefined) grid.cursor = { x: pane.x + l.cursor, y };
  });
  grid.line(pane.x, pane.y + pane.height - 1, [{ text: hint, style: { fg: "textMute" } }], pane.x + pane.width);
}
