# Changelog

## Unreleased

## 2027.1.0 (2027-01-01)

- On Windows, prompts no longer open a window for each git command wisp runs

## 2026.12.15 (2026-12-31)

- `/workflows` lists background tasks, with a running workflow's agents under each phase as they work
- `wisp import` opens a Claude Code transcript as a wisp session, with its history shown and its conversation resumed, also one started on another account
- `wisp export` writes a session to a `.wisp` file that another wisp imports, and `wisp export --claude` hands it to the Claude Code CLI
- `/import` lists the folder's Claude Code sessions and `.wisp` files to open, and `/export` saves the session beside it or copies the `claude` command, in the terminal and on the web page
- Moving a session to a profile signed into another Claude account no longer leaves a conversation Claude Code refuses to resume

## 2026.12.14 (2026-12-31)

- A session that messaged another hears from wisp when that session's turn is refused or stops before answering, instead of waiting for good
- The `sessions` tool lists each session's model and account, so an agent can tell an Opus session from a DeepSeek one
- The iPhone app marks wisp's notes about another session as "About", as the terminal and web page do

## 2026.12.13 (2026-12-30)

- `wisp keys` shows what each key press sends, for keys that don't work in your terminal
- Running a held queue is also ctrl+r, for machines where something else takes alt+r

## 2026.12.12 (2026-12-30)

- An iPhone app, built and installed from Linux with xtool
- Model names from other makers read as they write them, as DeepSeek or GLM

## 2026.12.11 (2026-12-28)

- Your own devices can invite people and manage pools, MCP servers and session folders from anywhere, not only at the computer that runs the agents
- The web page has /invite, /share, /rewind, /mcp, /add-dir, /effort, /stats and /id, and an invite button on its devices screen
- Sidebar folders fold with f or a second click, list their 8 newest sessions with a row for the rest, and the folder you worked in last comes first
- /devices and /settings rows open with a second click, and the keys under the screen, the agent's questions and permission choices click too
- A session on a gateway account such as Nexus can ask your own Claude or Codex account for help
- Long sessions open at once on their last turns, and earlier turns load as you scroll up to them
- In the terminal, text that arrives while you're scrolled up is marked in the middle of the prompt box's top line. Click it to jump to the end
- Background work, such as a command or subagent left running, shows as "N in background". Click it to see the list and stop one
- /sub-model picks the model subagents run on, so an Opus 5 session can hand work to a newer model
- A guest's own Claude Code agents, from its .claude/agents folders, are offered to the agent working on its computer

## 2026.12.10 (2026-12-25)

- One line installs wisp: install.sh on Linux, install.ps1 on Windows, which also puts it on your PATH
- A guest can pick any account you gave it, in its own sessions and in ones shared with its pool. The rest show as unavailable

## 2026.12.9 (2026-12-25)

- /update on Windows downloads the new release and swaps it in, and so does a downloaded wisp on Linux
- A click anywhere inside an open tool call or thinking block closes it

## 2026.12.8 (2026-12-25)

- A session shared with a pool keeps the account you picked, for your prompts and for messages from other sessions. Only pool members' turns move to the pool's accounts, and a move off a Nexus account no longer keeps the Nexus model
- Tables are drawn as a grid in the terminal, cells wrapping in their columns when it's narrow, and a table right under a line of text is no longer read as text
- Messages use the whole width of the transcript. `[layout] proseWidth` brings a limit back
- `thinkingOpen` in /settings opens thinking blocks as they stream. A click still closes one

## 2026.12.7 (2026-12-25)

- /rewind goes back to before one of the session's prompts: the conversation of both agents and the folder's files, saved before each prompt. "Undo the last rewind" brings it all back, and you're asked first when files changed by hand would be overwritten
- A pool's page on /devices makes an invite: whoever joins with it pairs and lands in that pool
- Idle compaction in /settings: a Claude session left with a large context compacts shortly before its prompt cache expires, so coming back later doesn't pay to cache it all again. It's off by default
- Agents can message other sessions. The first message between two sessions asks you, and "Always allow" links them. Each message shows dim in both sessions, and after 6 without you prompting either session they wait for you (alt+r or "let through" sends them on). /settings changes the 6
- /id copies the open session's id, and a session's right-click menu has "copy id"
- Agents list the sessions in their own folder unless they ask for all, and can't message a guest's session
- Sessions that were never prompted are hidden on the web page too, and removed when the core starts after a day
- Copying from the transcript keeps the text as written: wrapped lines join again, code blocks lose the `│`, and a whole message copies its markdown
- Claude Code and Codex can run on Fireworks through Nexus, several profiles at once and beside your own sign-ins. `[profiles.NAME] gateway = "nexus"` with an optional `agent`, `model` and `home` makes one. It needs `nexus` installed and signed in, and its model list is Nexus's
- /settings adds Claude or Codex on Nexus and runs `nexus login`
- A turn's end line shows its real generation speed, output tokens over the time they streamed, and Nexus profiles no longer show Claude Code's made-up cost
- ask_agent can ask a Nexus account even from the same program, so Claude can hand work to Claude on DeepSeek
- Nexus profiles show their pass and 5-hour meters
- Meters show the exact percent left, such as 99.97%, when it isn't whole
- A subagent's model shows in its heading, also for anyone who opens the session later. One run on a Nexus account is named for the account
- A new Claude session shows its context and the autocompact mark during its first turn, not only after it

## 2026.12.6 (2026-12-24)

- A guest who is refused sees why, such as the session running in a mode that doesn't ask before tools
- Guests prompt in Ask, Plan or Strict by default. /settings can let them prompt in Auto or any mode, and you're told when a guest's prompt was refused
- In a session with other people you see what each of them is typing, just above the prompt, and they see yours

## 2026.12.5 (2026-12-24)

- /share lists the people you invited. Share the open session with one of them, or its whole folder, where they see every session and start their own
- A session link can be pasted into /join or the first screen, like an invite
- A prompt you send while the agent runs a tool goes to it when that tool is done, inside the same turn, and shows in the conversation where it was taken. Sent while the agent only writes, it still waits for the turn to end

## 2026.12.4 (2026-12-23)

- Codex runs in wisp beside Claude Code. `[profiles.NAME] agent = "codex"` makes an account Codex's, or add one in /settings, and `[agent] profile = "NAME"` starts new sessions on it. It needs `codex` installed and signed in
- Claude can have Codex do a task as its subagent, and Codex can have Claude. Ask for it by name. You're asked before it starts
- Model, effort and mode are remembered for each agent on its own
- The first screen and other text say agents where they said Claude
- A session can be shared by Claude and Codex. Start a prompt with `@codex` or `@claude`, or pick the other's account with /profile, and it reads what it missed. Prompts then go to the last one you named
- The context meter greys out the part past where the agent compacts
- Drag in the conversation to select its text, without the sidebar. It is copied when you let go
- Pools group guests on /devices. A pool can have its own accounts and a share of their limits, split among its members
- Each pool has a section at the top of the sidebar with its shared sessions and a new session row. /share moves the open session there. Members can prompt it while it runs in a mode that asks before tools
- /note now opens /devices, where the note for guests has its own row
- Sessions have notes that everyone in the session edits at once. /notes or alt+t opens them beside the conversation, and on the web page /notes opens them. A note marked for the agent goes to it before the next prompt
- /share can copy a link to the open session. Anyone with it opens the session in a browser or with `wisp join <link>`, with no invite, until you turn the link off

## 2026.12.3 (2026-12-22)

- Every core now connects to the relay wss://wisp.wavedash.eu unless its config names another, so an invite works with nothing to set up. The relay cannot read what is sent. `[remote] relay = "off"`, or off in /settings, turns it off
- /mcp on the computer that runs Claude lists Claude Code's own MCP servers and turns them on or off for the folder
- An invite for a guest goes through the relay first and no longer names this computer's private addresses, such as 192.168.1.20

## 2026.12.2 (2026-12-22)

- The agent can start a thread, a new session beside yours that works on its own, and tell you how it is going when you ask. It asks before starting one unless the session is in yolo
- The web page on a phone: the prompt stays in sight with the keyboard up, and the conversation keeps to its end as replies come in. Usage and keys open over the session list, not under it.
- The web's model list shows program models such as Mythos, and a new web page takes effect on the next reload. A finished turn is notified as soon as the phone is locked or the app is left.
- Without Claude Code installed, wisp's own copy is now 2.1.354, which has Opus 5.6 and Sonnet 5.6
- Claude can run on Windows: pick Use Claude on this machine on the first screen, or run `wisp ui --local` when the computer has joined others
- A subagent open in the pane or on the web has a row of its own: its model, the context it fills, its tool calls and its time, live while it runs
- A limited device's bar shows its own allowance and what it has spent of it, with the account's percent once the account nears the owner's reserve

## 2026.12.1 (2026-12-17)

- What woke the agent (a finished background task) is one short row, not the whole command
- /send with no name goes to the computer picked in the sidebar
- A path pasted after /send stays the command's path, not an attached picture
- A new session starts with the mode, model and effort you last chose on that computer, never yolo
- /stats and `wisp stats` show who used how much of each account in tokens in, out and cache in, with each person's estimated percent of the plan, and guests shown to each other only as numbers
- Guests and chosen devices of full access can be limited on /devices or from /stats: a reserve of each account they cannot touch, an allowance in percent of the plan per window, and which models and effort they may pick

## 2026.12.0 (2026-12-17)

- wisp has a version, `YYYY.MM.N`, and `wisp version` prints it with its commit
- A built wisp says when a new release is out, and `[update] follow = "commits"` follows main instead
- A subagent opens in a pane beside the conversation, which keeps its place, and its block stays a few lines
- The sidebar shows the account's usage and a settings row at its bottom, and its list scrolls above them
- The sidebar and the subagent pane resize by dragging their edge or by keys, kept across restarts, and prose wraps at `[layout] proseWidth`
- /effort opens a picker of the levels the model has, with ultracode on or off for the session
- wisp says when main has new commits, and `wisp update` or /update pulls them
- A launch screen with the logo, this wisp's commit and what is new
- /changelog and `wisp changelog` show this list
- `wisp install` puts a built wisp in ~/.local/bin
- An installed wisp updates itself from the folder it was built in
- Long text in a one-line field scrolls instead of being cut off
- Yolo mode: `[core] yolo = true` allows it here, and a guest can turn it on for their own computer
- The "Don't ask" mode is now called Strict
- Reading a picture on another computer gives the agent the picture, not its bytes
- /add-dir adds a folder to a session, and on another computer only the person there can add one
- fetch_file brings a file from another computer once the person there allows it
- Every folder a computer lends is listed under it in the sidebar, and a session can start in any
- a - add folder and x - remove folder in the sidebar, kept across restarts
- /send and `wisp send` send a file to another computer
- Sessions on a computer that lends a folder can use that computer's own MCP servers
- /mcp lists those servers and turns each on or off
- /mcp and `wisp mcp` add and remove servers, by command, URL or pasted JSON
- On Linux the core and each session run in systemd units of their own, so running out of memory stops one session and not wisp
- A prompt keeps its line breaks in the conversation
- The agent's questions are answered from a form, not allowed or rejected
- A phone layout for the web client
- Files can be sent between computers, from the terminal and the web
- The web client shows what the terminal client shows
- The guest note wraps, and /note reads a long one
- Each guest can have their own accounts, with a fallback when a limit is hit
- Models load for a session on another computer
- New folders from inside wisp, and a computer can share another folder
- Notes from the owner to guests
- Less text on every screen
- A guest's session carries nothing of the owner's machine or instructions
- /devices lists the computers you are connected to, and forgets one
- The sidebar picks the computer and folder a session runs in
- An invited computer lends one folder and touches only its own sessions
- Bare `wisp` opens the terminal client, with a first-run screen when nothing is set up
- A Linux and a Windows build of the whole program
- A tray icon for the core, and the logo on the web page
- /invite, and `wisp join` to pair and share the current folder in one command
- Sessions whose tools run on another computer
- Account limits kept fresh, and `wisp limits`
- Pictures in prompts: paste, attach and see them in the terminal and on the phone
- A long session no longer stutters on the phone when the keyboard opens
- Key hints read "key - action"
- Subagents in the conversation, with what they were asked and an overview
- The latest limits are kept across a restart
- One client for several computers, and introducing a device to other computers
- Push notifications on the phone
- A relay, and a web client for the phone
- Pairing by ticket or code, over an encrypted channel
- A device can unpair itself, and the ticket QR opens the web client
- The prompt has room around it, and the status bar stands apart
- The status bar can be walked from the prompt, and a key moves to the next account
- Each response names the account that produced it
- A settings screen where every setting can be edited, accounts included
- The model and account show before the first prompt
- Account profiles, with an optional switch when a limit is hit
- The context size updates during a turn
- Queued prompts, @ file completion, and archiving and deleting sessions
- A changes pill with a list of changed files
- Code highlighted by language, and edits drawn as diffs
- Model badges, and /clear
- Compaction, agent-started turns and mode names in the conversation
- /exit as another name for /quit
- A picker for the model, effort and permission mode
- A notice when the core is older than the client, and `wisp restart`
- Session titles from Claude Code, denied calls, a right-click menu, and rename
- wisp: a core that keeps sessions, and a terminal client
