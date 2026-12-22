---
anchors: [src/core/lock.ts#lockFile, src/core/server.ts#startCore]
date: 2026-12-22
---
# One core per data folder: a lock on `<data>/core.lock`

The core holds an exclusive, non-blocking `flock` on `<data>/core.lock` for its life and writes
its pid there for the error message. A second core on the same folder (any socket) exits 3.
The kernel drops the lock when the process dies, however it dies, so a stale file never blocks.
Bun has no flock in `node:fs`, so it is called from libc through `bun:ffi` (`libc.so.6`: Linux
with glibc). Checked: a second process gets -1, and a killed holder frees the lock.
Windows has none, so `CreateFileW` opens the file sharing reads only, which fails for a second core.
**Rules out:** an O_EXCL pid file (a dead pid needs a liveness check, the check races with a
starting core, and a reused pid looks alive).
