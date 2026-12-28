// A throwaway core for the interop check: the test harness's fake agent, a remote listener on
// 127.0.0.1, temp folders, no relay. Prints one JSON line with a ticket and the address, then
// approves every device that pairs by code and prints the code it saw.
import { join } from "node:path";
import { remoteLayer } from "../../src/core/remote.ts";
import { startFake, tempDir } from "../../test/support/harness.ts";

process.env.WISP_RELAY = "off";
const dir = tempDir();
const fake = await startFake(join(dir.path, "core"), { remote: { listen: "127.0.0.1:0" }, remoteLayer: remoteLayer() });
const owner = await fake.client();
const info = (await owner.request({ type: "core_info" })) as { remote?: { addresses?: string[] } };
const address = info.remote?.addresses?.[0] ?? "";
const { ticket } = (await owner.request({ type: "create_ticket", approver: true })) as unknown as { ticket: string };

// Linux Foundation has no WebSocket client, so the Swift side speaks records over TCP and this
// turns them into a WebSocket: a type byte, a 4-byte big-endian length, the payload.
const record = (type: string, payload: Uint8Array = new Uint8Array(0)) => {
  const out = new Uint8Array(5 + payload.length);
  out[0] = type.charCodeAt(0);
  new DataView(out.buffer).setUint32(1, payload.length);
  out.set(payload, 5);
  return out;
};
type Bridged = { buffer: Uint8Array; ws?: WebSocket };
const bridge = Bun.listen<Bridged>({
  hostname: "127.0.0.1",
  port: 0,
  socket: {
    open(sock) {
      sock.data = { buffer: new Uint8Array(0) };
    },
    data(sock, chunk) {
      const joined = new Uint8Array(sock.data.buffer.length + chunk.length);
      joined.set(sock.data.buffer);
      joined.set(chunk, sock.data.buffer.length);
      let at = 0;
      while (joined.length - at >= 5) {
        const length = new DataView(joined.buffer, at + 1, 4).getUint32(0);
        if (joined.length - at - 5 < length) break;
        const type = String.fromCharCode(joined[at]!);
        const payload = joined.slice(at + 5, at + 5 + length);
        at += 5 + length;
        if (type === "u") {
          const ws = new WebSocket(new TextDecoder().decode(payload));
          ws.binaryType = "arraybuffer";
          sock.data.ws = ws;
          ws.onopen = () => sock.write(record("o"));
          ws.onmessage = (e) =>
            sock.write(typeof e.data === "string" ? record("t") : record("b", new Uint8Array(e.data as ArrayBuffer)));
          ws.onclose = (e) => {
            sock.write(record(e.code === 1006 ? "f" : "c", new TextEncoder().encode(e.reason ?? "")));
            sock.end();
          };
        } else if (type === "b") sock.data.ws?.send(payload);
        else if (type === "x") sock.data.ws?.close(1000);
      }
      sock.data.buffer = joined.slice(at);
    },
    close(sock) {
      sock.data.ws?.close(1000);
    },
  },
});
console.log(JSON.stringify({ ticket, address, cwd: dir.path, bridge: bridge.port }));

const approved = new Set<string>();
setInterval(async () => {
  const list = (await owner.request({ type: "list_devices" })) as { pending: { pending: string; code: string }[] };
  for (const p of list.pending) {
    if (approved.has(p.pending)) continue;
    approved.add(p.pending);
    console.log(JSON.stringify({ approved: p.code }));
    await owner.request({ type: "approve_device", pending: p.pending, name: "code phone" });
  }
}, 100);

process.on("SIGTERM", async () => {
  await fake.core.stop();
  dir[Symbol.dispose]();
  process.exit(0);
});
