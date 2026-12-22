import { readFileSync } from "node:fs";
import { join } from "node:path";

/** What a core runs. Faces are left out so a UI change does not make the core look stale. */
const SOURCES = [
  "src/core/**/*.ts",
  "src/wire/**/*.ts",
  "src/protocol.ts",
  "src/config-edit.ts",
  "src/durable.ts",
  "src/local-socket.ts",
  "src/claude-program.ts",
  "src/build.ts",
  "src/main.ts",
  "package.json",
  "bun.lock",
];

/** A short hash over the core's sources in the checkout at `root`. */
export function buildIdOf(root: string): string {
  const hash = new Bun.CryptoHasher("sha256");
  const paths = new Set(SOURCES.flatMap((pattern) => [...new Bun.Glob(pattern).scanSync({ cwd: root })]));
  for (const path of [...paths].sort()) {
    hash.update(`${path}\0`);
    hash.update(readFileSync(join(root, path)));
    hash.update("\0");
  }
  return hash.digest("hex").slice(0, 12);
}

declare const WISP_BUILD_ID: string | undefined;

let mine: string | undefined;

/** The build of the code this process is running, computed once. */
export function buildId(): string {
  // A compiled program has no checkout: tools/build-windows.ts writes its build in.
  if (typeof WISP_BUILD_ID === "string") return WISP_BUILD_ID;
  mine ??= buildIdOf(join(import.meta.dir, ".."));
  return mine;
}

declare const WISP_VERSION: string | undefined;

/** `2026.12.0`: calendar versions, the month's releases counted from 0 (kb/versions.md). */
export const VERSION_FORM = /^(\d{4})\.(\d{1,2})\.(\d+)$/;

/** The `version` in package.json at `root`, or undefined before the first release. */
export function packageVersionOf(root: string): string | undefined {
  try {
    const v = (JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version?: unknown }).version;
    return typeof v === "string" && VERSION_FORM.test(v) ? v : undefined;
  } catch {
    return undefined;
  }
}

/** The version package.json names, baked into a compiled program by tools/build-windows.ts. */
export function packageVersion(): string | undefined {
  if (typeof WISP_VERSION === "string") return WISP_VERSION || undefined;
  return packageVersionOf(join(import.meta.dir, ".."));
}

/** Below zero when `a` is older than `b`. Each part compares as a number: 2026.12.10 is after 2026.12.9. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return (pa[i] ?? 0) - (pb[i] ?? 0);
  return 0;
}
