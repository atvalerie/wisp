// A session in one file, to carry to another wisp: its log, its agents' conversations and its pictures (kb/session-bundle.md).
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import type { Event, SessionId } from "../protocol.ts";
import { claudeConfigDir } from "./catalog.ts";
import { claudeProject } from "./claude-fork.ts";
import { adoptTranscript, profileOwner } from "./claude-owner.ts";
import { codexHome } from "./codex-env.ts";
import type { HandlerContext } from "./handler.ts";
import { backendOf, DEFAULT_PROFILE } from "./profiles.ts";
import { type Session, sidecarPath, WispError } from "./session.ts";
import { writeSession } from "./session-write.ts";

/** The first line of a bundle. `blobs`: the folder its pictures' paths start with where it was made. */
type Head = { wisp: "session"; version: 1; id: SessionId; title: string; cwd: string; blobs: string };

/** A file of an agent's conversation, by where it goes in that agent's config folder. */
type Part =
  | { head: Head }
  | { event: Event }
  | { resumes: Record<string, string> }
  | { agent: string; backend: string; profile: string; file: string; bytes: string }
  | { blob: string; bytes: string };

/** Whether bytes are a bundle: gzip, which a transcript never is. */
export const isBundle = (bytes: Uint8Array) => bytes[0] === 0x1f && bytes[1] === 0x8b;

/** Writes `session` to `path` as one gzipped JSON-lines file. */
export function exportBundle(ctx: HandlerContext, session: Session, path: string): void {
  const info = session.info();
  if (info.worker) throw new WispError("unsupported", "a session on another computer can't be exported yet");
  const blobs = join(ctx.data, "blobs", info.id);
  const parts: Part[] = [
    { head: { wisp: "session", version: 1, id: info.id, title: info.title, cwd: info.cwd, blobs } },
  ];
  for (const event of session.events) parts.push({ event });
  const resumes = readResumes(ctx.data, info.id);
  parts.push({ resumes });
  for (const agent of info.agents) {
    const id = resumes[agent.agent];
    if (!id) continue;
    const profile = agent.profile ?? DEFAULT_PROFILE;
    const dir = configDir(ctx, agent.backend, profile);
    for (const file of conversationFiles(agent.backend, dir, id, info.cwd)) {
      const bytes = readFileSync(join(dir, file)).toString("base64");
      parts.push({ agent: agent.agent, backend: agent.backend, profile, file, bytes });
    }
  }
  for (const file of walk(blobs)) {
    parts.push({ blob: relative(blobs, file), bytes: readFileSync(file).toString("base64") });
  }
  const text = parts.map((p) => JSON.stringify(p)).join("\n");
  writeFileSync(path, Bun.gzipSync(Buffer.from(text)), { mode: 0o600 });
}

/**
 * Makes session `id` from a bundle. Each agent's conversation goes to the profile given, else one
 * of the same name and agent here, else that agent's default, under the folder the session runs in.
 * Claude Code's transcripts are handed to that profile's account (kb/claude-owner.md).
 */
export function importBundle(
  ctx: HandlerContext,
  id: SessionId,
  bytes: Uint8Array,
  r: { cwd?: string; profile?: string },
): { title: string; owner: "adopted" | "kept" | "unknown" } {
  let parts: Part[];
  try {
    parts = new TextDecoder()
      .decode(Bun.gunzipSync(new Uint8Array(bytes)))
      .split("\n")
      .map((line) => JSON.parse(line));
  } catch {
    throw new WispError("bad_request", "that isn't a wisp export");
  }
  const head = parts.find((p): p is { head: Head } => "head" in p)?.head;
  if (head?.wisp !== "session" || head.version !== 1) throw new WispError("bad_request", "that isn't a wisp export");
  const cwd = r.cwd ?? head.cwd;
  if (!isAbsolute(cwd) || !isDir(cwd)) {
    throw new WispError("bad_request", `the folder ${cwd} isn't here: give one with --cwd`);
  }
  const blobs = join(ctx.data, "blobs", id);
  const backends = new Map<string, string>();
  const profiles = new Map<string, string>();
  for (const p of parts) {
    if ("event" in p && p.event.type === "agent_added") backends.set(p.event.agent, p.event.backend);
  }
  for (const [agent, backend] of backends) profiles.set(agent, profileHere(ctx, backend, r.profile));
  // Where each file goes is decided before anything is written, so a clash leaves nothing behind.
  const files = parts.flatMap((p) => {
    if (!("file" in p)) return [];
    const profile = profiles.get(p.agent) ?? DEFAULT_PROFILE;
    const dir = configDir(ctx, p.backend, profile);
    const file = p.backend === "claude" ? join("projects", claudeProject(cwd), stripProject(p.file)) : p.file;
    if (file.split(/[\\/]/).includes(".."))
      throw new WispError("bad_request", "that export names a file outside its folder");
    return [{ ...p, target: join(dir, file), dir }];
  });
  for (const f of files) {
    if (existsSync(f.target)) {
      throw new WispError("bad_request", `this computer already has that conversation: ${f.target}`);
    }
  }
  let owner: "adopted" | "kept" | "unknown" = "kept";
  for (const f of files) {
    mkdirSync(dirname(f.target), { recursive: true, mode: 0o700 });
    writeFileSync(f.target, Buffer.from(f.bytes, "base64"), { mode: 0o600 });
  }
  for (const f of files) {
    if (f.backend !== "claude" || !f.target.endsWith(".jsonl") || f.file.split("/").length > 3) continue;
    const account = profileOwner(f.dir, f.target);
    if (!account) owner = "unknown";
    else if (adoptTranscript(f.target, account) && owner === "kept") owner = "adopted";
  }
  for (const p of parts) {
    if (!("blob" in p)) continue;
    if (p.blob.split(/[\\/]/).includes("..")) continue;
    mkdirSync(dirname(join(blobs, p.blob)), { recursive: true, mode: 0o700 });
    writeFileSync(join(blobs, p.blob), Buffer.from(p.bytes, "base64"), { mode: 0o600 });
  }
  const events = parts.flatMap((p) => ("event" in p ? [here(p.event, head, cwd, blobs, profiles)] : []));
  const resumes = parts.find((p): p is { resumes: Record<string, string> } => "resumes" in p)?.resumes ?? {};
  writeSession(
    ctx.data,
    id,
    events.map(({ by: who, at, seq: _, ...body }) => ({ by: who, at, body: body as never })),
    resumes,
  );
  return { title: head.title, owner };
}

/** An event as it reads here: the new folder, pictures where they now are, profiles of this computer, no pool. */
function here(event: Event, head: Head, cwd: string, blobs: string, profiles: Map<string, string>): Event {
  const moved = JSON.parse(JSON.stringify(event).replaceAll(JSON.stringify(head.blobs).slice(1, -1), blobs));
  if (moved.type === "session_created") return { ...moved, cwd };
  if (moved.type === "agent_profile") return { ...moved, profile: profiles.get(moved.agent) ?? DEFAULT_PROFILE };
  if (moved.type === "session_pooled") return { ...moved, pool: undefined };
  return moved;
}

/** The profile an agent of `backend` goes to here. */
function profileHere(ctx: HandlerContext, backend: string, asked: string | undefined): string {
  const list = ctx.hooks.profiles?.list() ?? [];
  const fits = (id: string) => backendOf(ctx.hooks.profiles?.spec(id)) === backend;
  if (asked && fits(asked)) return asked;
  const chosen = ctx.hooks.defaults?.profile;
  if (chosen && fits(chosen)) return chosen;
  if (fits(DEFAULT_PROFILE)) return DEFAULT_PROFILE;
  return list.find((p) => fits(p.id))?.id ?? DEFAULT_PROFILE;
}

function configDir(ctx: HandlerContext, backend: string, profile: string): string {
  const dir = ctx.hooks.profiles?.spec(profile)?.dir;
  return backend === "codex" ? codexHome(dir) : (dir ?? claudeConfigDir());
}

/** The files resume reads for one conversation, relative to the agent's config folder. */
function conversationFiles(backend: string, dir: string, id: string, cwd: string): string[] {
  if (!/^[\w-]+$/.test(id)) return [];
  if (backend === "codex") return [...new Bun.Glob(`sessions/**/rollout-*-${id}.jsonl{,.zst}`).scanSync({ cwd: dir })];
  const projects = join(dir, "projects");
  let names: string[] = [];
  try {
    names = readdirSync(projects);
  } catch {}
  // The session's own folder first: an imported conversation can also be where it came from.
  const own = claudeProject(cwd);
  const project = [own, ...names].find((name) => existsSync(join(projects, name, `${id}.jsonl`)));
  if (!project) return [];
  const base = join(projects, project);
  return [join(base, `${id}.jsonl`), ...walk(join(base, id))].map((f) => relative(dir, f));
}

/** `projects/<folder>/rest` without its first two parts: the folder is the new session's. */
const stripProject = (file: string) => file.split(/[\\/]/).slice(2).join("/");

function readResumes(data: string, id: SessionId): Record<string, string> {
  try {
    return JSON.parse(readFileSync(sidecarPath(data, id), "utf8"));
  } catch {
    return {};
  }
}

function walk(dir: string): string[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const path = join(dir, name);
    return isDir(path) ? walk(path) : [path];
  });
}

function isDir(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Hands the session's Claude Code conversation to `claude` run by hand: copied into its own config
 * folder when the agent's profile is another, and given that folder's account. Returns the command.
 */
export function exportToClaude(ctx: HandlerContext, session: Session): string {
  const info = session.info();
  if (info.worker) throw new WispError("unsupported", "a session on another computer can't be exported yet");
  const resumes = readResumes(ctx.data, info.id);
  const agent = info.agents.find((a) => a.backend === "claude" && resumes[a.agent]);
  if (!agent) throw new WispError("bad_request", "this session has no Claude Code conversation yet");
  const id = resumes[agent.agent]!;
  const from = configDir(ctx, "claude", agent.profile ?? DEFAULT_PROFILE);
  const to = claudeConfigDir();
  const target = join(to, "projects", claudeProject(info.cwd), `${id}.jsonl`);
  if (from !== to || !existsSync(target)) {
    const files = conversationFiles("claude", from, id, info.cwd);
    if (!files.length) throw new WispError("bad_request", `the conversation ${id} isn't in ${from}`);
    if (existsSync(target)) throw new WispError("bad_request", `Claude Code already has that conversation: ${target}`);
    for (const file of files) {
      const out = join(to, "projects", claudeProject(info.cwd), stripProject(file));
      mkdirSync(dirname(out), { recursive: true, mode: 0o700 });
      writeFileSync(out, readFileSync(join(from, file)), { mode: 0o600 });
    }
  }
  const owner = profileOwner(to, target);
  if (owner) adoptTranscript(target, owner);
  return `cd ${quote(info.cwd)} && claude --resume ${id}`;
}

const quote = (path: string) => (/^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`);
