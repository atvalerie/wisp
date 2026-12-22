import { signInCommand } from "../../claude-program.ts";
import { codexSignIn } from "../../codex-program.ts";
import type { Profile } from "../../protocol.ts";
import { AGENT_NAMES, backendOf, profileLabel } from "../accounts.ts";
import type { Line, Span } from "../grid.ts";
import { openAgent, type State } from "../state.ts";
import { truncate, width } from "../text.ts";
import { LABEL, type SettingRow } from "./settings.ts";
import { limitGroups } from "./status.ts";

export const ADD_CODEX = "account.addCodex";

/** Where a new account's sign-in goes. The first of Codex uses Codex's own folder, so one signed in already works. */
export function newFolder(state: State, codex: boolean, name: string): string | undefined {
  if (!codex) return `~/.claude-${name}`;
  return state.profiles.some((p) => backendOf(p) === "codex") ? `~/.codex-${name}` : undefined;
}

/** The Account section: each profile, then the rows that add one, or the add in progress. */
export function accountRows(state: State): SettingRow[] {
  const view = state.settingsView!;
  const rows = state.profiles.flatMap((p) => profileRows(state, p));
  const input = view.input?.kind === "name" ? view.input : undefined;
  if (input) {
    const name = input.editor.text;
    const codex = input.id === ADD_CODEX;
    const prompt = "  name ".padEnd(LABEL);
    rows.push({
      id: input.id,
      act: { kind: "add", backend: codex ? "codex" : "claude" },
      field: {
        editor: input.editor,
        after: [
          { text: `   folder ${newFolder(state, codex, name || "<name>") ?? "~/.codex"}`, style: { fg: "textMute" } },
        ],
      },
      line: [{ text: prompt, style: { fg: "textDim" } }],
    });
  } else if (state.local) {
    for (const [id, backend, name] of [
      ["account.add", "claude", "Claude"],
      [ADD_CODEX, "codex", "Codex"],
    ] as const) {
      rows.push({
        id,
        act: { kind: "add", backend },
        line: [{ text: `  ${state.settings.glyphs.plus} add a ${name} account`, style: { fg: "text" } }],
        hint: "enter - name it",
      });
    }
  }
  if (view.offer) {
    const codex = backendOf(state.profiles.find((p) => p.id === view.offer!.profile)) === "codex";
    rows.push({
      id: "account.offer",
      act: { kind: "signIn", profile: view.offer.profile, dir: view.offer.dir },
      line: [{ text: `  sign in to ${view.offer.dir}`, style: { fg: "text" } }],
      hint: codex ? "enter - sign in with codex login" : "enter - open, then /login and exit",
    });
  }
  return rows;
}

function profileRows(state: State, p: Profile): SettingRow[] {
  const { glyphs, layout, keys } = state.settings;
  const view = state.settingsView!;
  const current = p.id === (openAgent(state)?.profile ?? "default");
  const a = p.account;
  const parts: Span[] = [];
  const add = (text: string | undefined, fg: string) => {
    if (text) parts.push({ text: (parts.length ? "   " : "") + text, style: { fg } });
  };
  let copy: string | undefined;
  if (view.confirm === p.id) {
    add(`remove ${profileLabel(state.profiles, p.id)} from the config? its folder stays   y/n`, "warn");
  } else if (a) {
    add(AGENT_NAMES[backendOf(p)], "text");
    add(a.plan, "text");
    if (layout.showEmail) add(a.email, "textDim");
    // A personal account's organization is named after its email, so it is shown only with it.
    if (a.organization && a.organization !== a.email && (layout.showEmail || !a.organization.includes("@"))) {
      add(a.organization, "textDim");
    }
  } else {
    copy = backendOf(p) === "codex" ? codexSignIn(p.dir) : signInCommand(p.dir);
    add(AGENT_NAMES[backendOf(p)], "text");
    add("not signed in", "warn");
    add(copy, "textDim");
  }
  if (view.confirm !== p.id) add(`profile ${p.id}`, "textMute");
  const input = view.input?.id === `profile.${p.id}` ? view.input : undefined;
  const name = input ? input.editor.text : truncate(profileLabel(state.profiles, p.id), LABEL - 3, glyphs.ellipsis);
  const gap = " ".repeat(Math.max(1, LABEL - 2 - width(name)));
  const after = input ? [{ text: "enter - keep   empty - default label", style: { fg: "textMute" } }] : parts;
  const mark = { text: current ? glyphs.current : " ", style: { fg: "success" } };
  const head: Line = input
    ? [mark, { text: " " }]
    : [mark, { text: ` ${name}${gap}`, style: { fg: p.available ? "text" : "textMute" } }, ...after];
  const hints = ["enter - switch", `${keys.relabel[0] ?? ""} - rename`];
  if (state.local && p.id !== "default") hints.push(`${keys.removeProfile[0] ?? ""} - remove`);
  if (state.local && !a) hints.push(`${keys.signIn[0] ?? ""} - sign in`);
  const editing = input ? { field: { editor: input.editor, after, column: LABEL - 2 } } : undefined;
  const rows: SettingRow[] = [
    {
      line: head,
      id: `profile.${p.id}`,
      act: { kind: "profile", id: p.id },
      ...(copy ? { copy } : {}),
      ...(editing ?? { hint: hints.join("   ") }),
    },
  ];
  const meters = limitGroups(state, state.profileLimits[p.id] ?? []);
  if (meters.length) {
    rows.push({ line: [{ text: " ".repeat(LABEL) }, ...meters.flatMap((g, i) => (i ? [{ text: "   " }, ...g] : g))] });
  }
  return rows;
}
