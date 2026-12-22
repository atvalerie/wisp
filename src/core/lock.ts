import { dlopen, FFIType, ptr } from "bun:ffi";
import { closeSync, ftruncateSync, openSync, readFileSync, writeSync } from "node:fs";

const LOCK_EX = 2;
const LOCK_NB = 4;

type Lock = { release(): void } | { heldBy: string };

// Opened on first use, never at import: the same program runs on Windows, where this library does not exist.
let libc: { symbols: { flock(fd: number, how: number): number } } | undefined;
function flock(fd: number, how: number): number {
  libc ??= dlopen(process.platform === "darwin" ? "libSystem.B.dylib" : "libc.so.6", {
    flock: { args: [FFIType.i32, FFIType.i32], returns: FFIType.i32 },
  });
  return libc.symbols.flock(fd, how);
}

/** Takes an exclusive lock on `path` for as long as this process lives, or until released. */
export function lockFile(path: string): Lock {
  if (process.platform === "win32") return lockWindows(path);
  const fd = openSync(path, "a+", 0o600);
  if (flock(fd, LOCK_EX | LOCK_NB) !== 0) {
    closeSync(fd);
    return { heldBy: holder(path) };
  }
  ftruncateSync(fd, 0);
  writeSync(fd, `pid ${process.pid}\n`);
  return { release: () => closeSync(fd) };
}

const holder = (path: string) => readFileSync(path, "utf8").trim() || "another process";

const GENERIC_WRITE = 0x40000000;
const FILE_SHARE_READ = 1;
const CREATE_ALWAYS = 2;
const FILE_ATTRIBUTE_NORMAL = 0x80;
const INVALID_HANDLE = -1n;
const ERROR_SHARING_VIOLATION = 32;

/** Windows has no flock: a handle that shares reading only keeps every other writer out until it closes. */
function lockWindows(path: string): Lock {
  const { i32, i64, ptr: pointer, u32 } = FFIType;
  const { symbols } = dlopen("kernel32.dll", {
    CreateFileW: { args: [pointer, u32, u32, pointer, u32, u32, pointer], returns: i64 },
    WriteFile: { args: [i64, pointer, u32, pointer, pointer], returns: i32 },
    CloseHandle: { args: [i64], returns: i32 },
    GetLastError: { args: [], returns: u32 },
  });
  const name = Buffer.from(`${path}\0`, "utf16le");
  const handle = symbols.CreateFileW(
    ptr(name),
    GENERIC_WRITE,
    FILE_SHARE_READ,
    null,
    CREATE_ALWAYS,
    FILE_ATTRIBUTE_NORMAL,
    null,
  );
  if (handle === INVALID_HANDLE) {
    const code = symbols.GetLastError();
    // The runtime may have reset the code since: a file that can be read is there and held.
    if (code !== ERROR_SHARING_VIOLATION && code !== 0) throw new Error(`cannot lock ${path}: Windows error ${code}`);
    return { heldBy: holder(path) };
  }
  const text = Buffer.from(`pid ${process.pid}\n`);
  symbols.WriteFile(handle, ptr(text), text.length, ptr(new Uint32Array(1)), null);
  return { release: () => void symbols.CloseHandle(handle) };
}
