// Browser-safe: what a device of `own` reach is told, the same in both clients.

/** What a guest's page says, since a page cannot share a folder itself. */
export const LEND_ELSEWHERE = "Open wisp in a folder on this computer to start a session.";

/** A refusal in the core's words: a guest is refused for more than one reason now (kb/client-reach.md). */
export const replyText = (error: unknown): string => (error as Error).message;

/** What the session's own people are told when a guest's prompt was refused for the mode. */
export const refusedText = (by: string, mode: string): string =>
  `${by} can't prompt in ${mode}: switch the mode, or allow it in /settings`;
