// Draws the README's screenshots from the real terminal renderer: a scripted session goes through
// the same frame() the client paints, and each cell becomes SVG text in the theme's colours.
// `bun tools/shots.ts` writes docs/images/*.png. Needs ImageMagick with librsvg.
import type { EventBody, WorkerInfo } from "../src/protocol.ts";
import type { State } from "../src/tui/state.ts";
import { frame } from "../src/tui/views/frame.ts";
import { workersArrived } from "../src/tui/workers.ts";
import { feed, NOW, opened, session, testState } from "../test/support/tui.ts";

const FONT = "GoogleSansCode Nerd Font";
const SIZE = 26;
const CELL_W = 15.6;
const CELL_H = 34;
const PAD = 28;

const a = "a1";
const ev = (body: object) => body as EventBody;

const TOWER: WorkerInfo = { name: "den-tower", os: "win32", root: "C:\\Users\\Dana\\game", device: "d4e5f6" };

function hero(): State {
  const state = testState(150, 34, { layout: { promptPadding: 1, promptRule: true } });
  state.local = true;
  state.machine = "nook";
  state.home = "/home/ada";
  state.cwd = state.newCwd = "/home/ada/Projects/tidepool";
  state.guests = new Set([TOWER.device]);
  state.sessions.push(
    session("s2", "/home/ada/Projects/tidepool", "Thumbnail cache", NOW - 3600_000),
    session("s3", "/home/ada/dotfiles", "Waybar usage widget", NOW - 7200_000),
    { ...session("s4", TOWER.root, "Fix the save menu", NOW - 600_000, "working"), worker: TOWER.name },
  );
  workersArrived(state, { profiles: [], workers: [TOWER] } as never);
  opened(state, session("s1", "/home/ada/Projects/tidepool", "Uploads over 50 MB", NOW), "claude-opus-5-5");
  feed(state, "s1", [
    ev({ type: "agent_model", agent: a, model: "default", resolved: "claude-opus-5-5", name: "Opus 5.5" }),
    ev({ type: "agent_mode", agent: a, mode: "auto" }),
    ev({
      type: "prompt",
      agent: a,
      text: "Uploads over 50 MB fail on staging but work locally. Find out why, and check the proxy too.",
    }),
    ev({ type: "tool_call", agent: a, call: "c1", name: "Agent", title: "Trace the upload path", input: {} }),
    ev({
      type: "subagent_started",
      agent: a,
      subagent: "p1",
      call: "c1",
      description: "Trace the upload path",
      kind: "Explore",
      model: "claude-haiku-4-5",
    }),
    ev({
      type: "tool_call",
      agent: a,
      call: "r1",
      name: "Read",
      title: "Read src/api/upload.ts",
      input: {},
      subagent: "p1",
    }),
    ev({ type: "tool_result", agent: a, call: "r1", ok: true, text: "88 lines", subagent: "p1" }),
    ev({
      type: "subagent_ended",
      agent: a,
      subagent: "p1",
      outcome: "completed",
      summary: "Uploads stream through src/api/upload.ts with a 200 MB cap. Nothing in the app limits them below that.",
      model: "claude-haiku-4-5",
      usage: { tokens: 31_200, toolUses: 9, durationMs: 38_400 },
    }),
    ev({
      type: "tool_call",
      agent: a,
      call: "b1",
      name: "Bash",
      title: "Bash: grep -rn 'client_max_body_size' deploy/",
      input: { command: "grep -rn 'client_max_body_size' deploy/" },
    }),
    ev({
      type: "tool_result",
      agent: a,
      call: "b1",
      ok: true,
      text: "deploy/nginx/staging.conf:14:    client_max_body_size 50m;\ndeploy/nginx/prod.conf:14:    client_max_body_size 250m;",
    }),
    ev({
      type: "message",
      agent: a,
      id: "m1",
      text: [
        "It's the proxy. **Staging's nginx caps request bodies at 50 MB**, and the app itself allows 200 MB, so nginx answers 413 before the upload reaches it.",
        "",
        "| Layer | Limit | Where |",
        "|---|---|---|",
        "| nginx, staging | 50 MB | `deploy/nginx/staging.conf:14` |",
        "| nginx, prod | 250 MB | `deploy/nginx/prod.conf:14` |",
        "| app | 200 MB | `src/api/upload.ts:31` |",
        "",
        "Setting staging to `250m` like prod fixes it. Want me to change it?",
      ].join("\n"),
    }),
    ev({
      type: "turn_ended",
      agent: a,
      reason: "completed",
      usage: { input: 9, output: 412, cacheRead: 61_000, cacheWrite: 8200, costUsd: 0.2114, durationMs: 52_000 },
    }),
    ev({ type: "agent_context", agent: a, usedTokens: 41_800, windowTokens: 1_000_000 }),
  ]);
  state.views.get("s1")!.expanded.add("b1");
  state.limits = {
    claude: [
      { name: "five_hour", usedPercent: 31, resetsAt: NOW + 2 * 3600_000 },
      { name: "seven_day", usedPercent: 12, resetsAt: NOW + 4 * 86400_000 },
    ],
  };
  return state;
}

/** Codex picks up where Claude stopped, in the same session. */
function handoff(): State {
  const state = testState(120, 30, { layout: { promptPadding: 1, promptRule: true, sidebarShown: false } });
  state.cwd = state.newCwd = "/home/ada/Projects/tidepool";
  opened(state, session("s1", "/home/ada/Projects/tidepool", "Uploads over 50 MB", NOW), "claude-opus-5-5");
  feed(state, "s1", [
    ev({ type: "prompt", agent: a, text: "Why do uploads over 50 MB fail on staging?" }),
    ev({
      type: "message",
      agent: a,
      id: "m1",
      text: "Staging's nginx caps request bodies at 50 MB. Setting it to `250m` like prod fixes it.",
    }),
    ev({
      type: "turn_ended",
      agent: a,
      reason: "completed",
      usage: { input: 9, output: 120, cacheRead: 0, cacheWrite: 0, costUsd: 0.04, durationMs: 9000 },
    }),
    ev({ type: "agent_added", agent: "a2", backend: "codex" }),
    ev({ type: "agent_model", agent: "a2", model: "gpt-5.5", name: "GPT-5.5" }),
    ev({ type: "agent_addressed", agent: "a2" }),
    ev({ type: "prompt", agent: "a2", text: "make that change, then check nginx still accepts the config" }),
    ev({
      type: "tool_call",
      agent: "a2",
      call: "e1",
      name: "Edit",
      title: "Edit deploy/nginx/staging.conf",
      input: {
        file_path: "/home/ada/Projects/tidepool/deploy/nginx/staging.conf",
        old_string: "    listen 443 ssl;\n    client_max_body_size 50m;",
        new_string: "    listen 443 ssl;\n    client_max_body_size 250m;",
      },
    }),
    ev({ type: "tool_result", agent: "a2", call: "e1", ok: true, text: "ok" }),
    ev({
      type: "tool_call",
      agent: "a2",
      call: "b2",
      name: "Bash",
      title: "Bash: nginx -t -c deploy/nginx/staging.conf",
      input: { command: "nginx -t -c deploy/nginx/staging.conf" },
    }),
    ev({ type: "tool_result", agent: "a2", call: "b2", ok: true, text: "syntax is ok\ntest is successful" }),
    ev({
      type: "message",
      agent: "a2",
      id: "m2",
      text: "Done. Staging now allows 250 MB, the same as prod, and `nginx -t` passes. It takes effect on the next deploy.",
    }),
    ev({
      type: "turn_ended",
      agent: "a2",
      reason: "completed",
      usage: { input: 18_400, output: 310, cacheRead: 12_000, cacheWrite: 0, durationMs: 21_000 },
    }),
    ev({ type: "agent_context", agent: "a2", usedTokens: 30_400, windowTokens: 272_000 }),
  ]);
  const view = state.views.get("s1")!;
  view.expanded.add("e1");
  view.expanded.add("b2");
  return state;
}

async function themeColors(): Promise<Record<string, string>> {
  const { DEFAULTS } = (await import("../src/tui/defaults.ts")) as {
    DEFAULTS: { theme: { colors: Record<string, string> } };
  };
  return DEFAULTS.theme.colors;
}

/** Box glyphs drawn as lines, by the arms each one has, so they meet across cells as in a terminal. */
const BOX: Record<string, string> = {
  "─": "lr",
  "━": "lr",
  "│": "ud",
  "┌": "rd",
  "┐": "ld",
  "└": "ru",
  "┘": "lu",
  "├": "udr",
  "┤": "udl",
  "┬": "lrd",
  "┴": "lru",
  "┼": "lrud",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function svg(state: State, colors: Record<string, string>): string {
  const { grid } = frame(state);
  const width = grid.width * CELL_W + PAD * 2;
  const height = grid.height * CELL_H + PAD * 2;
  const color = (role: string) => colors[role] ?? role;
  const out: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">`,
    `<rect width="100%" height="100%" fill="${colors.bg}"/>`,
    `<rect x="1.5" y="1.5" width="${width - 3}" height="${height - 3}" fill="none" stroke="${colors.border}" stroke-width="3"/>`,
    `<g font-family="${FONT}" font-size="${SIZE}" xml:space="preserve">`,
  ];
  for (let y = 0; y < grid.height; y++) {
    const top = PAD + y * CELL_H;
    for (let x = 0; x < grid.width; x++) {
      const i = y * grid.width + x;
      const bg = grid.bg[i]!;
      if (bg !== "none")
        out.push(
          `<rect x="${PAD + x * CELL_W}" y="${top}" width="${CELL_W + 0.5}" height="${CELL_H}" fill="${color(bg)}"/>`,
        );
    }
    for (let x = 0; x < grid.width; x++) {
      const i = y * grid.width + x;
      const ch = grid.chars[i]!;
      if (ch === "" || ch === " ") continue;
      const attrs = grid.attrs[i]!;
      const weight = attrs & 1 ? ` font-weight="bold"` : "";
      const style = attrs & 2 ? ` font-style="italic"` : "";
      const left = PAD + x * CELL_W;
      const mid = top + CELL_H / 2;
      const fg = color(grid.fg[i]!);
      const arms = BOX[ch];
      if (arms) {
        const w = ch === "━" ? 5 : 1.5;
        const cx = left + CELL_W / 2;
        const ends: [number, number][] = [];
        if (arms.includes("l")) ends.push([left, mid]);
        if (arms.includes("r")) ends.push([left + CELL_W, mid]);
        if (arms.includes("u")) ends.push([cx, top]);
        if (arms.includes("d")) ends.push([cx, top + CELL_H]);
        const horizontal = arms.includes("l") && arms.includes("r");
        for (const [ex, ey] of ends) {
          const [sx, sy] = horizontal && ey === mid ? [ex === left ? left + CELL_W : left, mid] : [cx, mid];
          out.push(
            `<line x1="${sx}" y1="${sy}" x2="${ex}" y2="${ey}" stroke="${fg}" stroke-width="${w}" stroke-linecap="square"/>`,
          );
        }
        continue;
      }
      out.push(`<text x="${left}" y="${top + CELL_H * 0.74}" fill="${fg}"${weight}${style}>${esc(ch)}</text>`);
      if (attrs & 4)
        out.push(
          `<line x1="${left}" y1="${top + CELL_H - 3}" x2="${left + CELL_W}" y2="${top + CELL_H - 3}" stroke="${fg}" stroke-width="1.5"/>`,
        );
    }
  }
  if (grid.cursor) {
    const { x, y } = grid.cursor;
    out.push(
      `<rect x="${PAD + x * CELL_W}" y="${PAD + y * CELL_H + 4}" width="${CELL_W}" height="${CELL_H - 8}" fill="${colors.accent2}"/>`,
    );
  }
  out.push("</g></svg>");
  return out.join("\n");
}

const colors = await themeColors();
for (const [name, scene] of [
  ["wisp", hero],
  ["handoff", handoff],
] as const) {
  const file = `/tmp/wisp-shot-${name}.svg`;
  await Bun.write(file, svg(scene(), colors));
  const done = Bun.spawnSync(["magick", "-background", "none", file, `docs/images/${name}.png`]);
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  console.log(`docs/images/${name}.png`);
}
