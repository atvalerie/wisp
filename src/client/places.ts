// Browser-safe: the web client imports this too.
import type { SessionInfo, WorkerInfo } from "../protocol.ts";

/** `worker` is absent for the computer that runs the agents. */
export type Place = { worker?: string; cwd: string };

export type Folder = { cwd: string; sessions: SessionInfo[] };

/** `here`: the one this client runs on. `guest`: invited, it sees itself and what pools share. `away`: not connected now. */
export type Computer = {
  worker?: string;
  name: string;
  os?: string;
  home?: string;
  here: boolean;
  guest: boolean;
  away: boolean;
  folders: Folder[];
};

export type PlacesInput = {
  core: string;
  /** "" when not told. */
  coreHome: string;
  /** Newest first. */
  sessions: SessionInfo[];
  workers: WorkerInfo[];
  /** Those that left while the client was open. */
  gone?: WorkerInfo[];
  device?: string;
  local: boolean;
  /** The folder this client was opened in, when it runs on the computer that runs the agents. */
  openCwd?: string;
  guest: boolean;
  guests?: ReadonlySet<string>;
  myHome?: string;
  /** To a guest: folders of the computer that runs the agents shared with it. */
  shared?: string[];
};

export function computers(i: PlacesInput): Computer[] {
  const byWorker = new Map<string, Computer>();
  const known = [
    ...i.workers.map((w) => ({ w, away: false })),
    ...(i.gone ?? []).filter((g) => !i.workers.some((w) => w.name === g.name)).map((w) => ({ w, away: true })),
  ];
  const core: Computer = {
    name: i.core,
    home: i.coreHome || (i.local ? i.myHome : undefined),
    here: i.local,
    guest: false,
    away: false,
    folders: [],
  };
  for (const { w, away } of known) {
    const mine = w.device === i.device;
    byWorker.set(w.name, {
      worker: w.name,
      name: w.name,
      os: w.os,
      ...(mine && i.myHome ? { home: i.myHome } : {}),
      here: mine,
      guest: !!i.guests?.has(w.device),
      away,
      // Every folder it lends, the one it was opened in first (kb/lent-folders.md).
      folders: away ? [] : [w.root, ...(w.folders ?? [])].map((cwd) => ({ cwd, sessions: [] })),
    });
  }
  if (i.local && i.openCwd !== undefined) core.folders.push({ cwd: i.openCwd, sessions: [] });
  for (const cwd of i.shared ?? []) core.folders.push({ cwd, sessions: [] });
  for (const s of i.sessions) {
    let at = core;
    if (s.worker !== undefined) {
      let worker = byWorker.get(s.worker);
      if (!worker) {
        // A guest is told only of its own worker, so another's that it sees through a pool is not away.
        worker = { worker: s.worker, name: s.worker, here: false, guest: false, away: !i.guest, folders: [] };
        byWorker.set(s.worker, worker);
      }
      at = worker;
    }
    let folder = at.folders.find((f) => f.cwd === s.cwd);
    if (!folder) {
      folder = { cwd: s.cwd, sessions: [] };
      at.folders.push(folder);
    }
    folder.sessions.push(s);
  }
  const others = [...byWorker.values()].sort((a, b) => Number(a.away) - Number(b.away) || a.name.localeCompare(b.name));
  // A guest sees the core's machine and other computers only for what is shared with it.
  const all = i.guest
    ? [core, ...others].filter(
        (c) => c.here || c.folders.some((f) => f.sessions.length) || (c === core && !!i.shared?.length),
      )
    : [core, ...others];
  return all.sort((a, b) => Number(b.here) - Number(a.here));
}

export const samePlace = (a: Place | undefined, b: Place | undefined) =>
  !!a && !!b && (a.worker ?? "") === (b.worker ?? "") && a.cwd === b.cwd;

/** `~` for the home folder, and cut from the left to `width` keeping whole folders: `…\Admin\Downloads`. */
export function shortPath(path: string, home: string | undefined, width = Infinity): string {
  const windows = /^[a-zA-Z]:[\\/]|^\\\\/.test(path);
  let shown = path;
  if (home && (windows ? path.toLowerCase().startsWith(home.toLowerCase()) : path.startsWith(home))) {
    const rest = path.slice(home.length);
    if (rest === "" || /^[\\/]/.test(rest)) shown = `~${rest}`;
  }
  const chars = [...shown];
  if (chars.length <= width || width < 5) return shown;
  const parts = shown.split(/(?=[\\/])/);
  let tail = "";
  while (parts.length && [...tail].length + [...parts.at(-1)!].length <= width - 1) tail = parts.pop()! + tail;
  return `…${tail || chars.slice(chars.length - width + 1).join("")}`;
}

/** Why a folder is too broad to make available whole, or undefined. */
export function tooBroad(path: string, home: string): string | undefined {
  const p = path.replace(/[\\/]+$/, "");
  if (p === "" || /^[a-zA-Z]:$/.test(p)) return "it is a whole drive";
  if (home && p.toLowerCase() === home.replace(/[\\/]+$/, "").toLowerCase()) return "it is your whole home folder";
  return undefined;
}

/** Whether `path` is `root` or inside it, by the text alone, as a computer of `os` compares paths. */
export function withinRoot(root: string, path: string, os?: string): boolean {
  const windows = os === "win32";
  const norm = (p: string) => {
    const cut = (windows ? p.replace(/\//g, "\\") : p).replace(/[\\/]+$/, "");
    return windows ? cut.toLowerCase() : cut;
  };
  const r = norm(root);
  const p = norm(path);
  return p === r || p.startsWith(`${r}${windows ? "\\" : "/"}`) || r === "";
}

/** A path on the core's machine typed elsewhere: `~` is that machine's home, a bare name is under `cwd`. */
export function corePath(arg: string, home: string, cwd: string): string {
  const expanded = arg.replace(/^~(?=$|[\\/])/, home);
  if (/^([\\/]|[A-Za-z]:)/.test(expanded)) return expanded;
  const sep = cwd.includes("\\") ? "\\" : "/";
  return `${cwd.replace(/[\\/]+$/, "")}${sep}${expanded}`;
}
