---
anchors: [src/core/gateway.ts#gatewayModels, src/core/gateway-folder.ts#claudeModelId, src/core/gateway-folder.ts#codexCatalog, src/core/session.ts#Session.wordsAt]
date: 2026-12-25
---
# A gateway profile's models are Nexus's, named as each agent takes them

The picker lists `nexus model list --json` (each row's `shortId`), asked once per profile and saved
in its folder. Claude Code gets `<id>[1m]` when the row's `maxInputTokens` is a million or more: it
sizes its window from the suffix and strips it. Codex gets `nexus/auto` for `auto`, since the ChatGPT
app takes a model named `auto` as its own, and no MiniMax, whose template breaks on Responses. Codex's
`model_catalog_json` rows copy Nexus's fields. Without `supported_reasoning_levels`, `shell_type`,
`truncation_policy` and `base_instructions` Codex refuses the whole config.
A gateway's model names are not its agent's, so `[agent] model` and a session copied from another
profile give it none, and a model chosen before moving onto or off a gateway becomes the new profile's default.
**Why:** Claude Code's own list is Anthropic's, and Fireworks serves none of it under those names.
