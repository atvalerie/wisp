// A person's new folder on the core's machine. A worker's goes to the worker, which confines it to its root.
import { existsSync, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, posix, relative, resolve, win32 } from "node:path";
import { WispError } from "./session.ts";

const refuse = (why: string) => new WispError("bad_request", why);

/** Why `name` cannot be a new folder inside another, or undefined. `\` divides folders on Windows only. */
export function folderNameProblem(name: unknown, windows: boolean): string | undefined {
  if (typeof name !== "string" || name.trim() === "") return "a folder needs a name";
  if (name.length > 1024) return "that name is too long";
  if (/[\x00-\x1f\x7f]/.test(name)) return "a name cannot hold control characters";
  if (posix.isAbsolute(name) || win32.isAbsolute(name) || /^[a-zA-Z]:/.test(name)) {
    return "give a name inside the folder, not a whole path";
  }
  if (name.split(windows ? /[\\/]/ : /\//).includes("..")) return "a name cannot go up with ..";
  return undefined;
}

export const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return (
    rel === "" ||
    (rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(rel))
  );
};

const present = (path: string) => {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
};

/** The real path `name` names inside `parent`, its existing part's links resolved, refused unless inside `within`. */
function placed(parent: string, name: string, within: string): string {
  let existing = resolve(parent, name);
  const rest: string[] = [];
  while (!present(existing)) {
    rest.unshift(basename(existing));
    existing = dirname(existing);
  }
  const found = resolve(realpathSync(existing), ...rest);
  if (!inside(within, found)) throw refuse(`${name} leads outside ${within}: refused`);
  return found;
}

/**
 * Makes `name` inside `parent` on this machine. `anywhere`: the local socket, the person at this
 * machine. Any other device makes folders only inside the home folder of the user the core runs as.
 */
export function makeFolder(parent: unknown, name: unknown, anywhere: boolean, home = homedir()): string {
  if (typeof parent !== "string" || !isAbsolute(parent)) throw refuse("parent must be an absolute path");
  const problem = folderNameProblem(name, process.platform === "win32");
  if (problem) throw refuse(problem);
  let real: string;
  try {
    real = realpathSync(parent);
  } catch {
    throw refuse(`the folder ${parent} does not exist`);
  }
  if (!statSync(real).isDirectory()) throw refuse(`${parent} is not a folder`);
  const within = anywhere ? real : realpathSync(home);
  if (!inside(within, real)) throw refuse(`a device elsewhere makes folders only inside ${home}`);
  const path = placed(real, name as string, real);
  if (!inside(within, path)) throw refuse(`a device elsewhere makes folders only inside ${home}`);
  if (existsSync(path) && !statSync(path).isDirectory()) throw refuse(`${name} is a file`);
  mkdirSync(path, { recursive: true });
  return placed(real, name as string, real);
}
