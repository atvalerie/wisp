import { vtInput } from "./console-win.ts";
import { chord, decode } from "./keys.ts";

/** One chunk from the terminal as it came, control bytes spelled out, then what wisp reads it as. */
export function describe(data: string): string {
  const raw = [...data]
    .map((c) => {
      const code = c.codePointAt(0)!;
      if (c === "\x1b") return "ESC ";
      if (code < 0x20 || code === 0x7f) return `0x${code.toString(16).padStart(2, "0")} `;
      return c;
    })
    .join("")
    .trimEnd();
  const read = decode(data, true).inputs.map((i) => (i.type === "key" ? chord(i.key) : i.type));
  return `${raw.padEnd(24)} ${read.join(" ") || "nothing"}`;
}

/** `wisp keys`: what each key press sends, for finding out why a binding doesn't arrive. ctrl+c ends it. */
export async function keysCommand(): Promise<number> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    process.stderr.write("wisp keys needs a terminal\n");
    return 1;
  }
  stdin.setRawMode(true);
  await vtInput();
  process.stdout.write("Press keys to see what arrives. ctrl+c ends.\r\n");
  return new Promise((done) => {
    stdin.on("data", (chunk: Buffer) => {
      const data = chunk.toString("utf8");
      process.stdout.write(`${describe(data)}\r\n`);
      if (data === "\x03") {
        stdin.setRawMode(false);
        done(0);
      }
    });
    stdin.resume();
  });
}
