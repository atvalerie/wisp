import type { Event } from "../protocol.ts";
import type { Transcript } from "./transcript.ts";

/** `turn`: the seq of the turn it happened in. `at`: how many of that turn's items came before it. */
export type Landmark = { turn: number; at: number } & (
  | { kind: "compacted"; auto: boolean; tokensBefore: number; tokensAfter?: number }
  | { kind: "profile"; profile: string; reason: string }
  | { kind: "fresh"; reason: string }
  /** `files`: the folder went back too. `undone`: a rewind taken back. */
  | { kind: "rewound"; by: string; files: boolean; undone?: true }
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
    };
  if (e.type === "agent_fresh") return { ...at, kind: "fresh", reason: e.reason };
  return { ...at, kind: "profile", profile: e.profile, reason: e.reason ?? "" };
}

/** The line a rewind leaves in the transcript. */
export function rewoundText(m: Extract<Landmark, { kind: "rewound" }>): string {
  if (m.undone) return `rewind taken back by ${m.by}`;
  return m.files ? `rewound by ${m.by}` : `rewound by ${m.by}   conversation only`;
}
