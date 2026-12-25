<p align="center">
  <img src="assets/wisp-icon.svg" width="96" alt="wisp">
</p>

<h1 align="center">wisp</h1>

<p align="center">Run coding agents across several accounts and computers, and share them with friends.</p>

<p align="center">
  <img src="docs/images/wisp.png" width="820" alt="The wisp terminal client: a session with a subagent and a tool call, and two computers in the sidebar">
</p>

## What it is

wisp runs coding agent sessions on one computer and lets your other computers attach to them.
It runs Claude Code and Codex. Others can be added, and ACP is planned.

- **Sessions outlive the window.** Close the terminal and the session keeps running.
- **One sign-in, many computers.** The agents run on one computer of yours. Other computers join
  it with an invite and never hold your credentials.
- **Work where the code is.** A session runs in a folder on a computer. Pick the folder in the
  sidebar and the agent works there. That computer does not have to be the one the agents run on.
- **Guests.** Invite a friend and they work on their own computer through your account.
  They see nothing of yours.
- **A terminal client first.** There is also a web page for a phone or for people who prefer a
  browser.

wisp uses your own Claude Code and Codex sign-ins. It never reads or stores your credentials.

## Quick start

You need [Bun](https://bun.sh) 1.4 or newer and [Claude Code](https://claude.com/claude-code)
or [Codex](https://developers.openai.com/codex), signed in, on the computer that will run the
agents. That is Linux, or Windows, which is new there.

```sh
git clone https://github.com/atvalerie/wisp
cd wisp
bun install
bun src/main.ts
```

That opens the terminal client in the current folder. Type a prompt and press enter.

Claude Code is the agent until a profile says otherwise. For Codex, add this to
`~/.config/wisp/config.toml`, or pick "add a Codex account" in `/settings`:

```toml
[profiles.codex]
agent = "codex"      # dir = "~/.codex-work" for a second account

[agent]
profile = "codex"    # what new sessions start on
```

To run an agent on Fireworks through [Nexus](https://docs.fireworks.ai/nexus/llm-gateways), sign in
with `nexus login` and add a profile. wisp keeps its folder, so your own `~/.claude` and `~/.codex`
stay as they are:

```toml
[profiles.fast]
gateway = "nexus"
agent = "codex"      # Claude Code without it
model = "deepseek-v4p1-flash-1017-ultrafast"   # auto without it
# home = "~/nexus-work" for a second Nexus account
```

To get a single file with no Bun needed:

```sh
bun run build:linux     # dist/wisp
bun run build:windows   # dist/wisp.exe
```

## Install and update

On Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/atvalerie/wisp/main/install.sh | sh
```

On Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/atvalerie/wisp/main/install.ps1 | iex
```

To read a script before it runs, download it, look, then run it:

```sh
curl -fsSL https://raw.githubusercontent.com/atvalerie/wisp/main/install.sh -o install.sh
less install.sh
sh install.sh
```

```powershell
irm https://raw.githubusercontent.com/atvalerie/wisp/main/install.ps1 -OutFile install.ps1
notepad install.ps1
powershell -ExecutionPolicy Bypass -File install.ps1
```

Both are short and say what each step does. They need no sudo or admin rights, download the
release's program from GitHub, run it once to check it works, and only then put it in place.
[install.sh](install.sh) and [install.ps1](install.ps1) are in this repository too.

Each takes the latest release. Linux gets `~/.local/bin/wisp`, and Windows gets
`%LOCALAPPDATA%\Programs\wisp\wisp.exe`, added to your PATH. Releases are named by date,
`2026.12.0` and so on, and are on the [releases page](https://github.com/atvalerie/wisp/releases)
with built files attached. From a checkout, `dist/wisp install` puts a built wisp in
`~/.local/bin`. `wisp version` says which one you have.

`wisp update` brings the newest. A checkout follows main by default and a built wisp follows
releases. `[update] follow = "releases"` or `"commits"` in `~/.config/wisp/config.toml` picks the
other.

## Another computer

1. On the computer that runs the agents, type `/invite` and choose who it is for.
2. On the other computer, open `wisp` in a project folder and paste the invite.
3. The folder appears in the sidebar on both sides. Select it and type.

An invite works once, within five minutes. `/devices` lists the computers you are connected to
and the devices that can reach yours.

Windows can join as another computer too. See [docs/guest-windows.md](docs/guest-windows.md).

## From a phone

`wisp web` serves the web client on this computer. To reach it from outside your network, wisp
connects through a relay. The relay passes encrypted traffic and cannot read it. It is
`wss://wisp.wavedash.eu` unless `[remote] relay` in the config names another, or is `"off"`. You can run
your own: see [deploy/README](deploy/README).

## What a guest can and cannot do

| | Guest | Your own computer |
|---|---|---|
| Sessions in its own folder | yes | yes |
| Your sessions and folders | no | yes |
| Your settings, devices and invites | no | at the computer that runs the agents |
| Your instructions and memory in its sessions | not loaded | loaded |

Two things to know before you invite someone:

- They use your plan.
- Claude Code tells the model which account is signed in. wisp instructs the model not to
  repeat it to a guest, but that is an instruction and not a boundary.

And before you accept an invite: commands run on your computer as you. File tools stay inside
the folder you opened wisp in. Commands do not.

## More

- **Several accounts.** Profiles, with usage limits shown in the bar. `wisp limits --json`
  prints them for a status bar widget.
- **Pictures in prompts.** Paste one, or `wisp say --image PATH`.
- **Subagents and plan mode** as in Claude Code.
- **One agent asks the other.** Tell Claude to have Codex do something, or Codex to have Claude do it, and
  it works as a subagent you can watch.
- **Both in one session.** Start a prompt with `@codex` or `@claude`, or switch account with `/profile`.
  The other agent reads what it missed and carries on.
- **MCP servers of the computer a session runs on.** A guest's `.mcp.json` and `[mcp]` servers
  run on the guest's computer, for the guest's sessions there.
- **A tray icon** on Linux that marks sessions waiting for you.

## Commands

| | |
|---|---|
| `wisp` | the terminal client |
| `wisp join <invite>` | join another computer in one line |
| `wisp web` | the web client, on this computer |
| `wisp limits` | usage of each account |
| `wisp cores` | the computers this one is connected to |
| `wisp say "..."` | send one prompt without the client |

Inside the client, `f1` lists the keys and `/` lists the commands.

## How it is built

TypeScript on Bun, with the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)
and Codex's `app-server`.

```
src/core      owns sessions and runs the agents
src/tui       the terminal client
src/web       the web client
src/worker    file and shell tools on another computer
src/relay     passes encrypted traffic between devices
src/tray      the tray icon
src/wire      pairing and encryption (Noise XX)
src/protocol.ts   every message, in one file
kb/           one short note per design decision, each anchored to code
```

Clients never import from `src/core`. They share `src/protocol.ts` with it and nothing else.

## Working on it

```sh
bun run test        # the tests, in parallel. They never call a real model.
bun run check       # formatting and lint (Biome)
bun run typecheck
bun kb check        # every kb note still points at real code
```

`CLAUDE.md` holds the rules for people and coding agents working on wisp. Start with `kb/` to
find out why something is the way it is.

## Status

Early. The terminal client on Linux is used daily. Windows as another computer works and is
young. Running Claude on Windows is newer still. macOS is untested.

## License

MIT. See [LICENSE](LICENSE).
