// A session made from a Claude Code transcript: its history shown, its conversation resumed (kb/claude-import.md).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import type { Actor, EventBody, Result, SessionId } from "../protocol.ts";
import { claudeConfigDir } from "./catalog.ts";
import { claudeProject } from "./claude-fork.ts";
import { claudeHistory, type Recorded, transcriptRows } from "./claude-history.ts";
import { claudeConversations } from "./claude-list.ts";
import { adoptTranscript, profileOwner } from "./claude-owner.ts";
import type { HandlerContext } from "./handler.ts";
import { backendOf, DEFAULT_PROFILE } from "./profiles.ts";
import { Session, sidecarPath, WispError } from "./session.ts";
import { importBundle, isBundle } from "./session-bundle.ts";
import { writeSession } from "./session-write.ts";

export type Imported = { session: Session; owner: "adopted" | "kept" | "unknown" };

/**
 * Makes a session from the transcript at `path`. It is copied into the profile's config folder
 * when it is not there already, its owner rows are set to that profile's account, and the new
 * session's agent resumes it on the next prompt.
 */
export function importSession(
  ctx: HandlerContext,
  id: SessionId,
  by: Actor,
  r: { path: string; cwd?: string; profile?: string },
): Imported {
  const path = resolve(r.path);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    throw new WispError("bad_request", `couldn't read ${path}: ${(error as Error).message}`);
  }
  if (isBundle(bytes)) {
    const made = importBundle(ctx, id, bytes, r);
    return { session: opened(ctx, id, `from the export ${path}`), owner: made.owner };
  }
  return importClaude(ctx, id, by, path, bytes.toString("utf8"), r);
}

function importClaude(
  ctx: HandlerContext,
  id: SessionId,
  by: Actor,
  path: string,
  text: string,
  r: { cwd?: string; profile?: string },
): Imported {
  const blobs = join(ctx.data, "blobs", id);
  const rows = transcriptRows(text);
  const cwd = r.cwd ?? rows.find((row) => row.cwd)?.cwd;
  if (!cwd || !isAbsolute(cwd) || !isDir(cwd)) {
    throw new WispError("bad_request", `the folder ${cwd ?? "it ran in"} isn't here: give one with --cwd`);
  }
  const profile = r.profile ?? ctx.hooks.defaults?.profile ?? DEFAULT_PROFILE;
  const spec = ctx.hooks.profiles?.spec(profile);
  if (profile !== DEFAULT_PROFILE && !spec) throw new WispError("bad_request", `there is no profile ${profile}`);
  if (backendOf(spec) !== "claude") throw new WispError("bad_request", `${profile} isn't a Claude Code profile`);
  const conversation = rows.find((row) => row.sessionId)?.sessionId ?? basename(path, ".jsonl");
  if (!/^[\w-]+$/.test(conversation)) throw new WispError("bad_request", "that isn't a Claude Code transcript");
  const config = spec?.dir ?? claudeConfigDir();
  const target = join(config, "projects", claudeProject(cwd), `${conversation}.jsonl`);
  if (target !== path) {
    if (existsSync(target)) {
      throw new WispError("bad_request", `${profile} already has this conversation: import ${target} instead`);
    }
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    cpSync(path, target);
    const beside = join(dirname(path), conversation);
    if (isDir(beside)) cpSync(beside, join(dirname(target), conversation), { recursive: true });
  }
  const owner = profileOwner(config, target);
  const adopted = owner ? adoptTranscript(target, owner) : 0;
  const history = claudeHistory(text, cwd, blobs, by);
  const head: Recorded[] = [
    { by, at: Date.now(), body: { type: "session_created", cwd, title: history.title } },
    { by: { kind: "core" }, at: Date.now(), body: { type: "agent_added", agent: "a1", backend: "claude" } },
  ];
  if (profile !== DEFAULT_PROFILE) head.push({ by, at: Date.now(), body: agentBody("agent_profile", profile) });
  if (history.model) {
    head.push({ by: { kind: "agent", agent: "a1" }, at: Date.now(), body: agentBody("agent_model", history.model) });
  }
  writeSession(ctx.data, id, [...head, ...history.events], { a1: conversation });
  const session = opened(ctx, id, `from Claude Code conversation ${conversation} in ${cwd}`);
  return { session, owner: adopted ? "adopted" : owner ? "kept" : "unknown" };
}

/** Opens a session whose files were just written, and lists it. */
function opened(ctx: HandlerContext, id: SessionId, from: string): Session {
  const session = Session.open(id, ctx.hooks);
  ctx.sessions.set(id, session);
  ctx.hooks.changed?.(session);
  ctx.note(`session ${id} imported ${from}`);
  return session;
}

function agentBody(type: "agent_profile" | "agent_model", value: string): EventBody {
  return type === "agent_profile" ? { type, agent: "a1", profile: value } : { type, agent: "a1", model: value };
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * What a folder holds to import: the default profile's Claude Code conversations there, less those
 * a session already goes on with, and `.wisp` files, newest first.
 */
export function importChoices(
  ctx: HandlerContext,
  cwd: string,
): Omit<Extract<Result, { type: "import_choices" }>, "type"> {
  const taken = new Set<string>();
  for (const id of ctx.sessions.keys()) {
    try {
      for (const resume of Object.values(JSON.parse(readFileSync(sidecarPath(ctx.data, id), "utf8")))) {
        taken.add(String(resume));
      }
    } catch {}
  }
  const profile = ctx.hooks.defaults?.profile ?? DEFAULT_PROFILE;
  const spec = ctx.hooks.profiles?.spec(profile);
  const claude = backendOf(spec) === "claude" ? claudeConversations(spec?.dir ?? claudeConfigDir(), cwd, taken) : [];
  let names: string[] = [];
  try {
    names = readdirSync(cwd);
  } catch {}
  const files = names.flatMap((name) => {
    if (!name.endsWith(".wisp")) return [];
    try {
      const s = statSync(join(cwd, name));
      return s.isFile() ? [{ path: join(cwd, name), at: s.mtimeMs }] : [];
    } catch {
      return [];
    }
  });
  files.sort((a, b) => b.at - a.at);
  return { claude, files };
}
