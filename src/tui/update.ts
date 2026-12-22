// The update check and the changelog as the terminal client shows them (kb/update-check.md).

import { join } from "node:path";
import { mayAnswer } from "../local-socket.ts";
import { headLine, markSeen, type Section, sections, seenLines, unseen } from "../update/changelog.ts";
import { checkUpdate, keptUpdate, type Update, updateSettings, updateWords } from "../update/check.ts";
import { HOW_WORDS, type How, howToUpdate, updateBy } from "../update/cli.ts";
import { type Commit, thisCommit, thisRelease } from "../update/commit.ts";
import type { PanelRow } from "./types.ts";

/** What the launch screen says about this wisp: its commit, main's news, and changelog not yet seen. */
export type Launch = {
  commit?: Commit;
  /** The release this wisp is, when its commit is one. */
  release?: string;
  update?: Update;
  news: Section[];
  repo: string;
  /** What enter on the update panel does here. */
  how?: How;
  updating?: boolean;
};

type Holder = { launch?: Launch };

/**
 * Reads the changelog seen here, marks the newest as seen, and asks GitHub in the background.
 * Nothing waits for the answer: it arrives as a redraw, or never.
 */
export function startLaunch(state: Holder, changed: () => void, folder: string, configFile: string, live = true) {
  const commit = thisCommit();
  const all = sections();
  const settings = updateSettings(configFile, process.env, !!commit?.source);
  const release = thisRelease();
  state.launch = {
    ...(commit ? { commit } : {}),
    ...(release ? { release } : {}),
    news: unseen(all, seenLines(folder)),
    repo: settings.repo,
    how: howToUpdate(commit, folder),
  };
  if (live) markSeen(folder, all);
  if (!settings.check || !commit) return;
  const cache = join(folder, "update.json");
  // A printed frame shows only what is kept: it neither asks GitHub nor marks the news seen.
  if (!live) {
    const kept = keptUpdate({ sha: commit.sha, repo: settings.repo, follow: settings.follow, cache });
    if (kept) state.launch.update = kept;
    return;
  }
  void checkUpdate({ sha: commit.sha, repo: settings.repo, follow: settings.follow, cache }).then((update) => {
    if (!update || !state.launch) return;
    state.launch.update = update;
    changed();
  });
}

/** The update panel: main's new commits, newest first. */
export function updateRows(launch: Launch | undefined): PanelRow[] {
  const subjects = launch?.update?.subjects ?? [];
  if (!subjects.length) return [{ id: "none", label: launch?.update ? "nothing new on main" : "not checked yet" }];
  return subjects.map((subject, i) => ({ id: String(i), label: subject }));
}

export function updateTitle(launch: Launch | undefined): string {
  const words = updateWords(launch?.update);
  return `${words ? `${words}   ` : ""}${HOW_WORDS[launch?.how?.kind ?? "told"]}`;
}

/** Every section with lines, its version and date as a heading over them. */
export function changelogRows(): PanelRow[] {
  return sections()
    .filter((s) => s.lines.length)
    .flatMap((s) => [
      { id: s.head, label: headLine(s), heading: true },
      ...s.lines.map((line, i) => ({ id: `${s.head}:${i}`, label: line })),
    ]);
}

/** Runs what enter on the update panel says. Each line comes back as a notice. */
export async function runUpdate(
  state: Holder,
  say: (lines: string[], ok: boolean) => void,
  socket?: string,
): Promise<void> {
  const launch = state.launch;
  if (!launch || launch.updating) return;
  launch.updating = true;
  try {
    const how = launch.how ?? { kind: "told" };
    const done = await updateBy(how, launch.commit, launch.repo, launch.update);
    const restart = done.ok && done.lines.some((l) => l.startsWith("updated")) && socket && mayAnswer(socket);
    say(restart ? [...done.lines, "wisp restart - restart the core here"] : done.lines, done.ok);
  } finally {
    launch.updating = false;
  }
}
