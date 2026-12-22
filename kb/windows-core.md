---
anchors: [src/local-socket.ts#userPipe, src/local-socket.ts#isPipe, src/core/socket.ts#claimSocket, src/main.ts#defaultSocket, src/main.ts#defaultData]
date: 2026-12-22
---
# On Windows the core listens on a named pipe with a random name

The name is made once and kept in `%APPDATA%\wisp\pipe`, beside the device key. The data folder is
`%LOCALAPPDATA%\wisp`. A pipe is no file, so nothing checks for it, sets its mode or removes it:
only connecting tells whether a core is there. By Windows' defaults another user may open a pipe
to read but not to write, and the core says nothing before a hello.
**Why:** a fixed name could be taken first by another user, who would then receive prompts. One
who saw the name while a core ran could still take it once that core stopped.
**Rules out:** a Unix socket file. Windows has them, but under Wine, the only Windows this was run
on, Bun could not listen on one. Modes are not checked on the core's keys either (worker-windows).
