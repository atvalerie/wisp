import type { Event } from "../protocol.ts";
import type { Transcript } from "./transcript.ts";

/** `turn`: the seq of the turn it happened in. `at`: how many of that turn's items came before it. */
export type Landmark = { turn: number; at: number } & (
  | { kind: "compacted"; auto: boolean; tokensBefore: number; tokensAfter?: number; idle?: true }
  | { kind: "profile"; profile: string; reason: string }
  | { kind: "fresh"; reason: string }
  /** `files`: the folder went back too. `undone`: a rewind taken back. */
  | { kind: "rewound"; by: string; files: boolean; undone?: true }
  /** The agent messaged another session. `held`: it waits there for a person. */
  | { kind: "sent"; title: string; text: string; held?: true }
  /** This session and another message each other without asking now. */
  | { kind: "linked"; title: string }
);

/** Call once the transcript has applied `e`. */
export function landmarkOf(transcript: Transcript, e: Event): Landmark | undefined {
  if (e.type === "rewound" || e.type === "rewind_undone") {
    // After the last turn still seen: the rewind's own place in the session.
    const turn = transcript.turns.at(-1);
    const by = e.by.kind === "user" ? e.by.name : "wisp";
    const undone = e.type === "rewind_undone" ? { undone: true as const } : {};
    const files = e.type === "rewound" ? e.files : true;
    return { turn: turn?.seq ?? -1, at: turn?.items.length ?? 0, kind: "rewound", by, files, ...undone };
  }
  if (e.type === "peers_linked") {
    const turn = transcript.turns.at(-1);
    return { turn: turn?.seq ?? -1, at: turn?.items.length ?? 0, kind: "linked", title: e.peer.title };
  }
  if (e.type === "peer_sent") {
    const turn = transcript.turns.findLast((t) => t.agent === e.agent);
    const held = e.held ? { held: true as const } : {};
    return {
      turn: turn?.seq ?? -1,
      at: turn?.items.length ?? 0,
      kind: "sent",
      title: e.to.title,
      text: e.text,
      ...held,
    };
  }
  if (e.type !== "compacted" && e.type !== "agent_fresh" && !(e.type === "agent_profile" && e.reason)) return undefined;
  const turn = transcript.turns.findLast((t) => t.agent === e.agent);
  const at = { turn: turn?.seq ?? -1, at: turn?.items.length ?? 0 };
  if (e.type === "compacted")
    return {
      ...at,
      kind: "compacted",
      auto: e.auto,
      tokensBefore: e.tokensBefore,
      ...(e.tokensAfter ? { tokensAfter: e.tokensAfter } : {}),
      ...(e.idle ? { idle: true as const } : {}),
    };
  if (e.type === "agent_fresh") return { ...at, kind: "fresh", reason: e.reason };
  return { ...at, kind: "profile", profile: e.profile, reason: e.reason ?? "" };
}

/** How a compaction came about, as its line says it. */
export function compactedHow(m: { auto: boolean; idle?: true }): string {
  if (m.idle) return "while idle";
  return m.auto ? "automatically" : "on request";
}

/** The line a rewind leaves in the transcript. */
export function rewoundText(m: Extract<Landmark, { kind: "rewound" }>): string {
  if (m.undone) return `rewind taken back by ${m.by}`;
  return m.files ? `rewound by ${m.by}` : `rewound by ${m.by}   conversation only`;
}

/** The dim line over a message between sessions: which way it went, and to or from which. */
export function peerHead(way: "to" | "from" | "about", title: string, held?: boolean): string {
  return `msg ${way} session "${title}"${held ? "   held" : ""}`;
}

/** Which way a message came: "about" when wisp wrote it of that session (kb/peer-turn-ended.md). */
export const peerWay = (from: { notice?: true }) => (from.notice ? "about" : "from");

/** The line two linked sessions leave. */
export const linkedText = (title: string) => `linked with session "${title}"`;
