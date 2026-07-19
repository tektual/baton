# Baton chat/session menu

Baton v2.6 adds an in-chat menu that works inside normal OpenClaw agent sessions. It is complementary to the terminal `baton-menu` command.

## Tools

- `baton_chat_menu` opens a numbered menu and stores menu state per `agentId` + `sessionId`.
- `baton_chat_menu_select` handles the user's next number or value and either applies a change or returns the next prompt.

## Typical flow

1. User: `Open the Baton menu.`
2. Agent calls `baton_chat_menu({ agentId, sessionId })`.
3. Agent shows the returned `message` text.
4. User replies with `2`, `models`, `provider openai minute=20`, etc.
5. Agent calls `baton_chat_menu_select({ selection, agentId, sessionId })`.
6. Agent shows the next returned `message`.

The menu supports setup/status, model scanning, allow/remove models, tier assignment, provider/model blocks, minute/hour/day quotas, runtime mode, per-agent profiles, route tests, and validation.

## State

Menu state is stored in:

```text
.openclaw/baton/runtime/chat-menu-state.json
```

This is intentionally small and only stores the active section, pending action, recent numbered items, and active agent profile. Baton configuration still lives in the same model allowlist and runtime config files used by the plugin tools and terminal menu.
