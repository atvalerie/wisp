// The list over the prompt, as the terminal's: wisp's commands and the agent's while the prompt is a
// bare `/word`, the session's files while the cursor is in an `@` word. Arrows move, enter or tab picks.
import { WISP_COMMANDS } from "../tui/slash.ts";
import { ownCore } from "./cores.ts";
import { type Child, h } from "./dom.ts";
import type { Completion, WebState } from "./state.ts";

/**
 * The terminal's commands the page runs, by name. Left out: `/settings`, the terminal's own screen,
 * `/folder` and `/send`, since a browser has no folder to lend, `/update`, run where the core is, and
 * `/quit` and `/exit`, since a tab is closed instead.
 */
export const WEB_COMMANDS = new Set([
  "/model",
  "/effort",
  "/sub-model",
  "/invite",
  "/share",
  "/add-dir",
  "/mcp",
  "/stats",
  "/workflows",
  "/import",
  "/export",
  "/rewind",
  "/id",
  "/mode",
  "/profile",
  "/rename",
  "/new",
  "/join",
  "/clear",
  "/keys",
  "/devices",
  "/note",
  "/notes",
  "/sidebar",
  "/changes",
  "/files",
  "/archive",
  "/archived",
  "/delete",
]);

/** What this device may not run here is not listed, as in the terminal. */
function offered(state: WebState, name: string): boolean {
  const guest = ownCore(state);
  if (name === "/devices" || name === "/profile") return !guest && (name !== "/profile" || state.profiles.length > 1);
  if (name === "/note") return guest && !!state.note;
  if (name === "/invite") return !!state.welcome?.owner;
  if (name === "/mcp" || name === "/add-dir" || name === "/import" || name === "/export")
    return !!state.welcome?.owner && !!state.open;
  const session = [
    "/new",
    "/clear",
    "/rename",
    "/changes",
    "/archive",
    "/delete",
    "/effort",
    "/sub-model",
    "/share",
    "/rewind",
    "/id",
  ];
  if (session.includes(name)) return !!state.open;
  return true;
}

export function slashRows(state: WebState): Completion["rows"] {
  const own = WISP_COMMANDS.filter((c) => WEB_COMMANDS.has(c.name) && offered(state, c.name)).map((c) => ({
    id: c.name,
    label: c.name,
    description: c.description,
  }));
  const agent = (state.options?.commands ?? [])
    .filter((c) => !WISP_COMMANDS.some((w) => w.name === `/${c.name}`))
    .map((c) => ({ id: `/${c.name}`, label: `/${c.name}`, description: c.description }));
  return [...own, ...agent];
}

/** Those whose name starts with what is typed first, then those containing it. */
export function filtered(rows: Completion["rows"], typed: string): Completion["rows"] {
  const filter = typed.toLowerCase();
  if (!filter) return rows;
  const name = (r: Completion["rows"][number]) => r.label.slice(1).toLowerCase();
  const starts = rows.filter((r) => name(r).startsWith(filter));
  return [...starts, ...rows.filter((r) => !starts.includes(r) && name(r).includes(filter))];
}

/** The `@` word the cursor is in: where it starts and ends, and what is typed after the `@`. */
export function mentionAt(text: string, cursor: number): { start: number; end: number; query: string } | undefined {
  let start = cursor;
  while (start > 0 && !/\s/.test(text[start - 1]!)) start--;
  if (text[start] !== "@" || start >= cursor) return undefined;
  let end = cursor;
  while (end < text.length && !/\s/.test(text[end]!)) end++;
  return { start, end, query: text.slice(start + 1, cursor) };
}

/** What the list should be for the prompt now: slash, files for a query, or nothing. */
export function wanted(
  state: WebState,
  text: string,
  cursor: number,
): { kind: "slash"; query: string } | { kind: "files"; query: string; first: boolean } | undefined {
  if (!state.open || text === state.dismissed) return undefined;
  if (/^\/\S*$/.test(text)) return { kind: "slash", query: text.slice(1) };
  const m = mentionAt(text, cursor);
  return m ? { kind: "files", query: m.query, first: m.start === 0 } : undefined;
}

export function completionEls(state: WebState): Child[] {
  const c = state.completion;
  if (!c) return [];
  // On a phone the list is a sheet over the prompt, with a head to drag it closed by.
  const head = h(
    "div",
    { class: "complete-head phone-only" },
    h("div", { class: "grab", "aria-hidden": "true" }),
    h("span", { text: c.kind === "slash" ? "Commands" : "Files" }),
  );
  if (!c.rows.length)
    return [head, h("div", { class: "c-textMute none", text: c.kind === "slash" ? "no command" : "no file" })];
  return [head, ...rows(c)];
}

function rows(c: Completion): Child[] {
  return c.rows.map((r, i) =>
    h(
      "button",
      {
        class: `opt${i === c.selected ? " sel" : ""}`,
        role: "option",
        "aria-selected": i === c.selected ? "true" : "false",
        "data-complete": String(i),
        tabindex: "-1",
      },
      h("span", { class: "opt-label", text: r.dir ? `${r.label}/` : r.label }),
      r.description && h("span", { class: "c-textMute opt-desc", text: r.description }),
    ),
  );
}

/** The prompt with `@path` in place of the `@` word. A folder keeps the list open one level down. */
export function withMention(
  text: string,
  cursor: number,
  row: Completion["rows"][number],
): { text: string; cursor: number } | undefined {
  const m = mentionAt(text, cursor);
  if (!m) return undefined;
  const put = `@${row.label}${row.dir ? "/" : " "}`;
  return { text: text.slice(0, m.start) + put + text.slice(m.end), cursor: m.start + put.length };
}
