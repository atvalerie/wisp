# Joining someone's wisp from Windows, as a guest

Someone runs wisp on their own computer and invites you. Their agent, Claude or Codex, then works
in a project folder of yours: it changes files there and runs commands in it. The agent itself
runs on their computer. Only its tool calls come to yours, and only while wisp is open on yours.

## What it lets the other side do

Think of it as giving them a terminal on your computer, as you, while wisp is open.

- File reads and changes stay inside the folder you opened wisp in, links included.
- Commands do not. A command runs in PowerShell as your Windows user, starting in that folder, and
  can reach anything your user can, other folders and the network included.
- The person who invited you decides which changes and commands need their approval, so you are
  trusting that person and their computer.

So use a throwaway copy of a project, or better a virtual machine, not your everyday account.

## Install

In PowerShell:

```powershell
irm https://raw.githubusercontent.com/atvalerie/wisp/main/install.ps1 | iex
```

That puts `wisp.exe` in `%LOCALAPPDATA%\Programs\wisp` and on your PATH. To read the script first,
see [Install](../README.md#install). You can also download `wisp.exe` from the
[releases page](https://github.com/atvalerie/wisp/releases) and keep it anywhere.

## Paste the invite

They send you an invite, a line starting with `wisp1:`. It works once, within five minutes.

Open wisp in the project folder you want the agent to work in:

```powershell
cd C:\path\to\project
wisp
```

Pick Join with an invite and paste it. That is the whole setup. wisp says once that this folder
is available to their computer while wisp is open. Your computer shows up on theirs under its
computer name.

## Type

Type a prompt and press enter. The agent works in this folder, and you see its work as they do.
You see your own computer's sessions, and any they share with you.

Next time no invite is needed: open wisp in any project folder and that folder is shared until
you close it. wisp does not share your whole home folder or a whole drive. Open it in a project
folder instead.

Your Claude Code agents, in `%USERPROFILE%\.claude\agents` and the folder's own `.claude\agents`,
are sent to their wisp when you join, and the agent can hand work to them. They use the other
side's model. Join again after you change one.

For a computer with no one at it, `wisp join --headless` shares the folder without opening
wisp, until stopped.

What wisp keeps is in `%APPDATA%\wisp`. The key file there is protected only by your Windows user
account.

## Stopping it

- Close wisp. Nothing reaches your computer after that.
- To stop for good, run `wisp cores forget NAME`, and ask the person who invited you to remove
  your device.
