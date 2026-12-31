// A session's files written whole before anything opens it, for one made from another's history.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SessionId } from "../protocol.ts";
import type { Recorded } from "./claude-history.ts";
import { openLog } from "./log.ts";
import { logPath, sidecarPath } from "./session.ts";

/** Writes a session's log and sidecar in one go, before anything opens it. */
export function writeSession(data: string, id: SessionId, events: Recorded[], resumes: Record<string, string>): void {
  mkdirSync(join(data, "sessions"), { recursive: true, mode: 0o700 });
  const log = openLog(logPath(data, id));
  try {
    let last = 0;
    for (const [seq, e] of events.entries()) {
      // Seconds can go back across a transcript's resumes: the log's times only go forward.
      last = Math.max(last, e.at);
      log.append({ seq, at: last, by: e.by, ...e.body } as never);
    }
  } finally {
    log.close();
  }
  writeFileSync(sidecarPath(data, id), JSON.stringify(resumes), { mode: 0o600 });
}
