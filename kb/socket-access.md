---
anchors: [src/core/server.ts#startCore, src/core/socket.ts#claimSocket]
date: 2026-12-22
---
# The socket's file modes decide who may connect, and nothing else does

Bun's socket API exposes no peer credentials (no `SO_PEERCRED`: Bun-types 1.4.5 has only
`remoteAddress`). So access control is the file system: the socket is bound under `umask 077`
(never briefly open) and chmod 0600, inside a folder created 0700. A folder owned by another
user is refused. Linux checks write permission on a socket file at `connect`. Windows has a pipe (windows-core).
`welcome.user` is therefore just `$USER` of the core: anyone who can connect is that user.
**Rules out:** an auth token in `hello` (the file modes already say the same thing).
