// `/import` and `/export` on the page, as the terminal's: files in the session's folder where the core runs (kb/session-bundle.md).
import {
  EXPORT_TITLE,
  exportPath,
  IMPORT_TITLE,
  importedNote,
  importRows,
  NOTHING_TO_IMPORT,
  since,
} from "../client/carry.ts";
import { closeSheet, type Deps } from "./actions.ts";
import { copy } from "./share.ts";
import { notice } from "./state.ts";

/** The open session, when it is in a folder of the core's own machine. */
function placed(d: Deps) {
  const info = d.state.sessions.find((s) => s.id === d.state.open);
  if (!info) notice(d.state, "open a session in the folder first", "warn");
  else if (info.worker) notice(d.state, "this works in the core's own folders", "warn");
  else return info;
  d.changed();
  return undefined;
}

export async function openImport(d: Deps) {
  const info = placed(d);
  if (!info) return;
  const got = await d.link.request({ type: "import_choices", cwd: info.cwd });
  if (!got) return;
  const options = importRows(got, (at) => since(at, Date.now())).map((r) => ({
    id: r.id,
    label: r.label,
    ...(r.detail ? { detail: r.detail } : {}),
    ...(r.heading ? { heading: true } : {}),
  }));
  if (!options.length) notice(d.state, NOTHING_TO_IMPORT, "info", 4000);
  else d.state.sheet = { title: IMPORT_TITLE, kind: "import", options };
  d.changed();
}

export async function pickImport(d: Deps, path: string) {
  closeSheet(d);
  const made = await d.link.request({ type: "import_session", path });
  if (!made) return;
  notice(d.state, importedNote(made.owner), made.owner === "unknown" ? "warn" : "info", 5000);
  await d.link.open(made.session.id);
  d.changed();
}

export function openExport(d: Deps) {
  const info = placed(d);
  if (!info) return;
  const path = exportPath(info.cwd, info.title, info.id);
  d.state.sheet = {
    title: EXPORT_TITLE,
    kind: "export",
    options: [
      { id: path, label: "Save to a file", detail: path.split("/").at(-1)! },
      { id: "claude", label: "Go on in claude", detail: "copies the command" },
    ],
  };
  d.changed();
}

export async function pickExport(d: Deps, id: string) {
  const session = d.state.open;
  closeSheet(d);
  if (!session) return;
  const done = await d.link.request(
    id === "claude" ? { type: "export_session", session, claude: true } : { type: "export_session", session, path: id },
  );
  if (done?.command) await copy(d, done.command, `copied: ${done.command}`);
  else if (done?.path) notice(d.state, `saved ${done.path}`, "info", 6000);
  d.changed();
}
