import { signInCommand } from "../../claude-program.ts";
import { codexSignIn } from "../../codex-program.ts";
import type { Profile } from "../../protocol.ts";
import { accountKind, backendOf, profileLabel } from "../accounts.ts";
import type { Line, Span } from "../grid.ts";
import { openAgent, type State } from "../state.ts";
import { truncate, width } from "../text.ts";
import { LABEL, type SettingRow } from "./settings.ts";
import { limitGroups } from "./status.ts";

export const ADD_CODEX = "account.addCodex";
/** Claude Code, then Codex, on Fireworks through Nexus: a folder the core writes (kb/nexus-gateway.md). */
export const ADD_NEXUS = "account.addNexus";
export const ADD_NEXUS_CODEX = "account.addNexusCodex";

/** What an add row makes: the agent, and the gateway it goes through, if any. */
export function addKind(id: string): { codex: boolean; gateway: boolean } {
  return {
    codex: id === ADD_CODEX || id === ADD_NEXUS_CODEX,
    gateway: id === ADD_NEXUS || id === ADD_NEXUS_CODEX,
  };
}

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
    const { codex, gateway } = addKind(input.id);
    const prompt = "  name ".padEnd(LABEL);
    const where = gateway ? "on Nexus" : `folder ${newFolder(state, codex, name || "<name>") ?? "~/.codex"}`;
    rows.push({
      id: input.id,
      act: { kind: "add", backend: codex ? "codex" : "claude", ...(gateway ? { gateway: "nexus" as const } : {}) },
      field: {
        editor: input.editor,
        after: [{ text: `   ${where}`, style: { fg: "textMute" } }],
      },
      line: [{ text: prompt, style: { fg: "textDim" } }],
    });
  } else if (state.local) {
    for (const [id, backend, name] of [
      ["account.add", "claude", "add a Claude account"],
      [ADD_CODEX, "codex", "add a Codex account"],
      [ADD_NEXUS, "claude", "add Claude on Nexus"],
      [ADD_NEXUS_CODEX, "codex", "add Codex on Nexus"],
    ] as const) {
      const gateway = addKind(id).gateway ? { gateway: "nexus" as const } : {};
      rows.push({
        id,
        act: { kind: "add", backend, ...gateway },
        line: [{ text: `  ${state.settings.glyphs.plus} ${name}`, style: { fg: "text" } }],
        hint: "enter - name it",
      });
    }
  }
  if (view.offer) {
    const profile = state.profiles.find((p) => p.id === view.offer!.profile);
    const codex = backendOf(profile) === "codex";
    let hint = codex ? "enter - sign in with codex login" : "enter - open, then /login and exit";
    if (view.offer.gateway) hint = "enter - sign in with nexus login";
    rows.push({
      id: "account.offer",
      act: { kind: "signIn", profile: view.offer.profile, ...(view.offer.gateway ? {} : { dir: view.offer.dir }) },
      line: [{ text: `  sign in to ${view.offer.gateway ? "Nexus" : view.offer.dir}`, style: { fg: "text" } }],
      hint,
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
    add(accountKind(p), "text");
    add(a.plan, "text");
    if (layout.showEmail) add(a.email, "textDim");
    // A personal account's organization is named after its email, so it is shown only with it.
    if (a.organization && a.organization !== a.email && (layout.showEmail || !a.organization.includes("@"))) {
      add(a.organization, "textDim");
    }
  } else {
    copy = p.signIn ? p.signIn.join(" ") : backendOf(p) === "codex" ? codexSignIn(p.dir) : signInCommand(p.dir);
    add(accountKind(p), "text");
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
