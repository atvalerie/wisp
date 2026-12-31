<p align="center">
  <img src="assets/wisp-icon.svg" width="96" alt="wisp">
</p>

<h1 align="center">wisp</h1>

<p align="center">Run Claude Code and Codex from every computer you own, and share them with friends.</p>

<p align="center">
  <a href="#install">Install</a> &nbsp;&nbsp;
  <a href="#features">Features</a> &nbsp;&nbsp;
  <a href="#another-computer">Another computer</a> &nbsp;&nbsp;
  <a href="#guests">Guests</a> &nbsp;&nbsp;
  <a href="https://github.com/atvalerie/wisp/releases">Releases</a>
</p>

<p align="center">
  <img src="docs/images/wisp.png" width="900" alt="wisp in a terminal: a session with a subagent, a command and a table, and a friend's computer in the sidebar">
</p>

wisp runs your coding agents in the background on one computer, and you open them from your
other computers or a phone. Sessions keep going when you close the window, and Claude and Codex
can work in the same one.

It uses your own Claude Code and Codex sign-ins, and never reads or stores your credentials.

## Install

Linux:

```sh
curl -fsSL https://raw.githubusercontent.com/atvalerie/wisp/main/install.sh | sh
```

Windows, in PowerShell:

```powershell
irm https://raw.githubusercontent.com/atvalerie/wisp/main/install.ps1 | iex
```

Then run `wisp` in a project folder, type a prompt and press enter.

wisp drives the agents you already have, so [Claude Code](https://claude.com/claude-code) or
[Codex](https://developers.openai.com/codex) needs to be installed and signed in on the computer
that runs them.

<details>
<summary>Read the script before running it</summary>

Both scripts are short, and each step says what it does. They need no sudo or admin rights.
They download the latest release from GitHub, run it once to check it works, and only then put
it in place: `~/.local/bin/wisp` on Linux, and `%LOCALAPPDATA%\Programs\wisp\wisp.exe` on
Windows, which they add to your PATH.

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

Or read them here: [install.sh](install.sh), [install.ps1](install.ps1).

</details>

`wisp update` brings the newest release. `wisp version` says which one you have.

## Features

<p align="center">
  <img src="docs/images/handoff.png" width="760" alt="Claude finds a bug, then Codex makes the change in the same session">
</p>

- **Claude and Codex together.** Start a prompt with `@codex` or `@claude` and the other agent
  reads what it missed and carries on. Either one can also hand the other a task as a subagent
  you can watch.
- **Sessions outlive the window.** Close the terminal and the agent keeps working. Open wisp
  again, anywhere, and pick up where it is.
- **Several accounts.** Add a second Claude or Codex account, or a model on Fireworks through
  Nexus, and switch with `/profile`. The bar shows what's left on each plan.
- **Work on any of your computers.** The agents run on one computer, and a session can work in a
  folder on another. That computer needs no sign-in of its own.
- **Guests.** Invite a friend and they use your account from their own computer, in their own
  folders. They see nothing of yours unless you share it.
- **From a phone.** `wisp web` serves the same sessions as a web page, and an iPhone app in
  [`ios/`](ios/README.md) pairs the same way. It builds and installs from Linux with xtool.
- **What Claude Code has.** Subagents, plan mode, MCP servers, pictures in prompts, rewind.
- **Your look.** Colours, glyphs, layout and keys all come from settings (`ctrl+,`).

## Accounts

Claude Code is the agent until you add another. `/settings` adds a Codex account, a second
Claude account or a Nexus one. You can also write them in `~/.config/wisp/config.toml`:

```toml
[profiles.codex]
agent = "codex"      # dir = "~/.codex-work" for a second account

[profiles.fast]
gateway = "nexus"    # Fireworks, after `nexus login`
agent = "codex"
model = "deepseek-v4p1-flash-1017-ultrafast"

[agent]
profile = "codex"    # what new sessions start on
```

wisp keeps a Nexus account in its own folder, so your `~/.claude` and `~/.codex` stay as they are.
`wisp limits` prints every account's usage, and `wisp limits --json` feeds a status bar widget.

## Another computer

1. On the computer that runs the agents, type `/invite` and choose who it's for.
2. On the other computer, run `wisp` in a project folder and paste the invite.
3. The folder appears in the sidebar on both. Select it and type.

An invite works once, within five minutes. `/devices` lists who can reach yours. A Windows
computer can join too: see [joining from Windows](docs/guest-windows.md).

To reach wisp from outside your network, it connects through a relay that passes encrypted
traffic and can't read it. That's `wss://wisp.wavedash.eu` unless `[remote] relay` names
another or says `"off"`. You can [run your own](deploy/README).

## Guests

| | A guest | Your own computer |
|---|---|---|
| Sessions in its own folders | yes | yes |
| Your sessions | the ones you share | all |
| Your accounts | the ones you give it | all |
| Your settings, devices and invites | no | yes |
| Your instructions and memory | not loaded | loaded |

Before you invite someone:

- They use your plan.
- Claude Code tells the model which account is signed in. wisp tells the model not to repeat it
  to a guest, but that's an instruction, not a boundary.

Before you accept an invite: commands run on your computer as you. File tools stay inside the
folder you opened wisp in, and commands don't.

## Commands

| | |
|---|---|
| `wisp` | open wisp in this folder |
| `wisp join <invite>` | join another computer |
| `wisp web` | the web client |
| `wisp limits` | usage of each account |
| `wisp say "..."` | send one prompt without opening wisp |
| `wisp import <file>` | open a Claude Code transcript, or a session from another wisp |
| `wisp export <session>` | write a session to a file, or `--claude` to go on in `claude` |
| `wisp update` | install the newest release |

Inside wisp, `f1` lists the keys and `/` lists the commands.

## Platforms

| | Runs the agents | Joins another computer |
|---|---|---|
| Linux | yes | yes |
| Windows | yes, new | yes |
| macOS | untested | untested |

The terminal client on Linux is used every day. Releases are named by date and listed on the
[releases page](https://github.com/atvalerie/wisp/releases).

## Build from source

You need [Bun](https://bun.sh) 1.4 or newer.

```sh
git clone https://github.com/atvalerie/wisp
cd wisp
bun install
bun src/main.ts             # run it
bun run build:linux         # dist/wisp
bun run build:windows       # dist/wisp.exe
```

`dist/wisp install` puts a built wisp in `~/.local/bin`. A checkout's `wisp update` follows main,
and a release follows releases. `[update] follow = "commits"` or `"releases"` picks the other.

<details>
<summary>How it's built</summary>

TypeScript on Bun, with the [Claude Agent SDK](https://www.npmjs.com/package/@anthropic-ai/claude-agent-sdk)
and Codex's `app-server`. One core owns the sessions, and the terminal, web and iPhone clients attach to it.

```
src/core          owns sessions and runs the agents
src/tui           the terminal client
src/web           the web client
src/worker        file and shell tools on another computer
src/relay         passes encrypted traffic between devices
src/tray          the tray icon
src/wire          pairing and encryption (Noise XX)
src/protocol.ts   every message, in one file
ios/              the iPhone app (SwiftUI, built with xtool)
kb/               one short note per design decision, each anchored to code
```

```sh
bun run test        # never calls a real model
bun run check       # formatting and lint (Biome)
bun run typecheck
bun kb check        # every kb note still points at real code
bun tools/shots.ts  # redraws the screenshots above
```

`CLAUDE.md` holds the rules for people and agents working on wisp. `kb/` says why things are the
way they are.

</details>

## License

MIT. See [LICENSE](LICENSE).
