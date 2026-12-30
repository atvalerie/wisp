---
anchors: [ios/Sources/Wisp/UI/ModelSheet.swift, ios/Sources/Wisp/UI/ChatView.swift, ios/Sources/Wisp/Kit/Listing.swift]
date: 2026-12-28
---
# The iPhone model sheet holds only the models, and usage is a ring in the header

The sheet lists the main models, then rows that open Effort, Mode, Account and More models on
their own pages, as the Claude app does. Usage and context open from a ring beside the title. The Account page shows each account's limits
under it, and names accounts as the web does, never by the raw id or an email.
The header names the model alone and puts "Codex" or the gateway's name before it.
**Why:** with usage at the end of one long sheet, the accounts and the models arriving pushed
it off screen just after it showed, and some gateways list a lot of models. "Claude" before
every model read as "Claude Deepseek" for a model through Nexus.
