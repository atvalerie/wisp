import { signInCommand } from "../../claude-program.ts";
import type { Profile } from "../../protocol.ts";
import { profileLabel } from "../accounts.ts";
import type { Line, Span } from "../grid.ts";
import { openAgent, type State } from "../state.ts";
import { truncate, width } from "../text.ts";
import { LABEL, type SettingRow } from "./settings.ts";
import { limitGroups } from "./status.ts";

/** The Account section: each profile, then the row that adds one, or the add in progress. */
export function accountRows(state: State): SettingRow[] {
  const view = state.settingsView!;
  const rows = state.profiles.flatMap((p) => profileRows(state, p));
  const input = view.input?.id === "account.add" ? view.input : undefined;
  if (input) {
    const name = input.editor.text;
    const prompt = "  name ".padEnd(LABEL);
    rows.push({
      id: "account.add",
      act: { kind: "add" },
      field: {
        editor: input.editor,
        after: [{ text: `   folder ~/.claude-${name || "<name>"}`, style: { fg: "textMute" } }],
      },
      line: [{ text: prompt, style: { fg: "textDim" } }],
    });
  } else if (state.local) {
    rows.push({
      id: "account.add",
      act: { kind: "add" },
      line: [{ text: `  ${state.settings.glyphs.plus} add an account`, style: { fg: "text" } }],
      hint: "enter - name it",
    });
  }
  if (view.offer) {
    rows.push({
      id: "account.offer",
      act: { kind: "signIn", profile: view.offer.profile, dir: view.offer.dir },
      line: [{ text: `  sign in to ${view.offer.dir}`, style: { fg: "text" } }],
      hint: "enter - open, then /login and exit",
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
    add(a.plan, "text");
    if (layout.showEmail) add(a.email, "textDim");
    // A personal account's organization is named after its email, so it is shown only with it.
    if (a.organization && a.organization !== a.email && (layout.showEmail || !a.organization.includes("@"))) {
      add(a.organization, "textDim");
    }
  } else {
    copy = signInCommand(p.dir);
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
