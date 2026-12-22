import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { isPipe, mayAnswer } from "../local-socket.ts";

/** Creates the socket's folder private to this user, and refuses one another user owns. A pipe has none. */
export function claimSocket(path: string) {
  if (isPipe(path)) return;
  if (process.platform === "win32") throw new Error(`${path} is not a named pipe, as in \\\\.\\pipe\\wisp`);
  const dir = dirname(path);
  if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (statSync(dir).uid !== process.getuid!()) throw new Error(`${dir} belongs to another user`);
}

/** Whether a core answers on the socket already. */
export async function answers(path: string): Promise<boolean> {
  if (!mayAnswer(path)) return false;
  try {
    const socket = await Bun.connect({ unix: path, socket: { data() {} } });
    socket.end();
    return true;
  } catch {
    return false;
  }
}
