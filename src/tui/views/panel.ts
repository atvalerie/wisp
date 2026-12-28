import { shownDescription } from "../backend.ts";
import type { Grid, Span } from "../grid.ts";
import { formLines } from "../mcp-form.ts";
import { coreMcpNone, MCP_NONE } from "../mcp-panel.ts";
import { effortsOf, panelWindow } from "../panel.ts";
import type { PanelKind, State } from "../state.ts";
import { truncate, width } from "../text.ts";
import { drawOverview } from "./overview.ts";

const EMPTY: Partial<Record<PanelKind, string>> = {
  slash: "no command matches   enter - send as text",
  files: "no file matches   escape - close",
  changes: "no changes yet",
  background: "nothing runs in the background",
  stats: "no turns yet",
  mcp: MCP_NONE,
};

/** The picker: a title row with the effort levels and how many rows the filter left, then the rows. */
export function drawPanel(state: State, grid: Grid, area: { x: number; y: number; width: number; height: number }) {
  const panel = state.panel!;
  if (panel.kind === "subagents") return drawOverview(state, grid, area);
  const { glyphs } = state.settings;
  if (panel.mcp?.form) {
    grid.put(area.x, area.y, "Add an MCP server", { fg: "text", bold: true }, area.x + area.width);
    formLines(panel.mcp.form, area.width - 1, glyphs.ellipsis).forEach((l, i) => {
      grid.line(area.x + 1, area.y + 1 + i, l.line, area.x + area.width);
      if (l.cursor !== undefined) grid.cursor = { x: area.x + 1 + l.cursor, y: area.y + 1 + i };
    });
    return;
  }
  const { rows, top, visible } = panelWindow(state);
  const end = area.x + area.width;
  let x = grid.put(area.x, area.y, panel.title, { fg: "text", bold: true }, end);
  if (panel.kind === "stats" && state.owner && rows[panel.selected]?.device) {
    x = grid.put(x, area.y, `   ${state.settings.keys.guestLimits[0] ?? ""} - limits`, { fg: "textMute" }, end);
  }
  const levels = effortsOf(rows[panel.selected]);
  if (levels.length) {
    const chosen = levels.includes(panel.effort ?? "") ? panel.effort : levels[0];
    x = grid.put(x, area.y, "   effort ", { fg: "textMute" }, end);
    levels.forEach((level, i) => {
      const on = level === chosen;
      x = grid.put(x, area.y, (i ? "  " : "") + level, { fg: on ? "accent" : "textMute", bold: on }, end);
    });
    const { keys } = state.settings;
    x = grid.put(x, area.y, `   ${keys.left[0] ?? ""} ${keys.right[0] ?? ""}`, { fg: "textMute" }, end);
  }
  const total = panel.rows?.length ?? 0;
  let count = "";
  if (!panel.rows) count = "loading";
  else if (panel.kind !== "files" && state.editor.text.replace(/^\//, "")) count = `${rows.length} of ${total}`;
  if (count && x + width(count) + 3 <= end) grid.put(end - width(count), area.y, count, { fg: "textMute" });
  if (!rows.length) {
    let empty = "";
    if (panel.rows) {
      const own = panel.kind === "changes" && total ? undefined : EMPTY[panel.kind];
      empty =
        (panel.mcp?.core ? coreMcpNone(panel.mcp.backend ?? "claude") : own) ??
        (total ? "nothing matches the filter" : "there are none");
    }
    grid.put(area.x + 2, area.y + 1, truncate(empty, area.width - 2, glyphs.ellipsis), { fg: "textMute" }, end);
    return;
  }
  const mark = Math.max(width(glyphs.current), 1);
  const widest = Math.max(...rows.filter((r) => !r.heading).map((r) => width(r.label)));
  const reading = panel.kind === "note" || panel.kind === "changelog";
  const labelWidth = reading ? area.width - mark - 2 : Math.min(widest, Math.floor(area.width / 2));
  rows.slice(top, top + visible).forEach((row, i) => {
    const y = area.y + 1 + i;
    if (row.heading) {
      grid.put(
        area.x + mark + 1,
        y,
        truncate(row.label, area.width - mark - 1, glyphs.ellipsis),
        { fg: "textMute" },
        end,
      );
      return;
    }
    const selected = !reading && top + i === panel.selected;
    const bg = selected ? "accent" : "none";
    const fg = (role: string) => (selected ? "onAccent" : role);
    if (selected) grid.fill(area.x, y, area.width, 1, { fg: "onAccent", bg });
    const label = ` ${truncate(row.label, labelWidth, glyphs.ellipsis)}`;
    const spans: Span[] = [
      { text: row.current ? glyphs.current : " ".repeat(mark), style: { fg: fg("success"), bg } },
      { text: label, style: { fg: fg(row.unavailable ? "textMute" : "text"), bg, bold: selected } },
    ];
    const used = width(spans.map((s) => s.text).join(""));
    const detail = row.detail ? `  ${row.detail}` : "";
    const room = area.width - mark - 1 - labelWidth - 3 - width(detail);
    const tags = row.tags?.join("   ") ?? "";
    const left = room - (tags ? width(tags) + 3 : 0);
    let description = "";
    if (row.description && left > 4) description = truncate(shownDescription(row.description), left, glyphs.ellipsis);
    if ((description || tags) && room > 4) {
      spans.push({ text: " ".repeat(mark + 1 + labelWidth - used + 3), style: { bg } });
    }
    if (description && room > 4) spans.push({ text: description, style: { fg: fg("textMute"), bg } });
    if (tags && room > 4) {
      const text = (description ? "   " : "") + truncate(tags, room, glyphs.ellipsis);
      spans.push({ text, style: { fg: fg("textDim"), bg } });
    }
    grid.line(area.x, y, spans, end);
    if (detail) grid.put(end - width(detail), y, detail, { fg: fg("textMute"), bg }, end);
  });
}
