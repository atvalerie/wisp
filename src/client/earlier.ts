// How much of a session an attach asks for whole (kb/attach-outline.md). The web client imports this too.

/** Bytes of whole turns asked for when a session opens. */
export const OPEN_BYTES = 512 * 1024;

/** Bytes of earlier whole turns each load asks for. */
export const EARLIER_BYTES = 1024 * 1024;

/** What an outlined session's top row says. */
export function earlierText(turns: number, loading: boolean): string {
  if (loading) return "loading earlier turns";
  return turns === 1 ? "1 earlier turn" : `${turns} earlier turns`;
}
