// What `/import` and `/export` show, in the words every client uses (kb/session-bundle.md).
import type { Result } from "../protocol.ts";

export type ImportChoices = Omit<Extract<Result, { type: "import_choices" }>, "type">;

/** Where `/export` saves a session: its folder, named for its title. */
export function exportPath(cwd: string, title: string, id: string): string {
  const name =
    title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 40) || id;
  return `${cwd.replace(/[\\/]+$/, "")}/${name}.wisp`;
}

/** The rows `/import` lists: each group under its heading, a row's id the path to import. */
export function importRows(
  choices: ImportChoices,
  when: (at: number) => string,
): { id: string; label: string; detail?: string; heading?: true }[] {
  const rows: { id: string; label: string; detail?: string; heading?: true }[] = [];
  if (choices.claude.length) rows.push({ id: "head claude", label: "Claude Code", heading: true });
  for (const c of choices.claude) rows.push({ id: c.path, label: c.title, detail: when(c.at) });
  if (choices.files.length) rows.push({ id: "head files", label: "Files", heading: true });
  for (const f of choices.files) rows.push({ id: f.path, label: f.path.split(/[\\/]/).at(-1)!, detail: when(f.at) });
  return rows;
}

/** What a finished import says, beyond opening the session. */
export const importedNote = (owner: "adopted" | "kept" | "unknown") =>
  owner === "unknown" ? "imported, but this profile's account isn't known yet" : "imported";

/** "3 min ago", "2 h ago", or the date for anything older than a day. */
export function since(at: number, now: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86_400) return `${Math.floor(s / 3600)} h ago`;
  return new Date(at).toISOString().slice(0, 10);
}

export const IMPORT_TITLE = "Import";
export const EXPORT_TITLE = "Export";
export const NOTHING_TO_IMPORT = "nothing to import here";
