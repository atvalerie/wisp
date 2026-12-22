/** The signals that end the UI. On Windows ctrl+break is SIGBREAK and closing the window is SIGHUP. */
export function endSignals(platform: string = process.platform): Record<string, number> {
  if (platform === "win32") return { SIGINT: 2, SIGBREAK: 21, SIGHUP: 1 };
  return { SIGTERM: 15, SIGHUP: 1, SIGINT: 2, SIGQUIT: 3 };
}

/** Whether ctrl+z can hand the terminal to the shell. A Windows console has no job control. */
export const canSuspend = (platform: string = process.platform) => platform !== "win32";

/**
 * What `wisp ui` without `--core` or `--local` opens. `bare`: no command was given. `ran`: a core has
 * run on this machine. A Windows computer that only joined others opens on them (kb/tui-first-run.md).
 */
export function uiTarget(
  names: string[],
  how: { bare: boolean; ran: boolean },
  platform: string = process.platform,
): { local: true } | { core: string; others: string[] } | { firstRun: true } {
  if (how.ran) return { local: true };
  if (platform === "win32" && names.length) return { core: names[0]!, others: names.slice(1) };
  if (platform !== "win32" && (names.length || !how.bare)) return { local: true };
  return { firstRun: true };
}
