import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Loaded before every test file (bunfig.toml). A core that read the owner's real `[remote]` table
// would listen on the owner's port and dial the owner's relay under a test key.
const home = mkdtempSync(join(tmpdir(), "wisp-test-home-"));
process.env.XDG_CONFIG_HOME = join(home, "config");
process.env.XDG_DATA_HOME = join(home, "data");
process.env.XDG_STATE_HOME = join(home, "state");
// Nor the owner's running core: the default socket lives under XDG_RUNTIME_DIR.
process.env.XDG_RUNTIME_DIR = join(home, "run");
mkdirSync(process.env.XDG_RUNTIME_DIR, { mode: 0o700 });
// Nor the owner's desktop: a core a test starts must not put a tray on the live session bus.
delete process.env.DBUS_SESSION_BUS_ADDRESS;
// Nor the owner's Claude Code folder: a worker a test starts reads its custom agents (src/worker/agents.ts).
process.env.CLAUDE_CONFIG_DIR = join(home, "claude");
// Nor the public relay every core uses unless its config says otherwise.
process.env.WISP_RELAY = "off";
// Nor GitHub: a client a test starts never asks it for updates (src/update/check.ts).
process.env.WISP_UPDATE_CHECK = "off";
// No test starts a systemd unit on the machine it runs on. test/units.test.ts injects its own runner.
process.env.WISP_SYSTEMD ??= "off";
process.on("exit", () => rmSync(home, { recursive: true, force: true }));
