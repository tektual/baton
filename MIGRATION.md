# Migrating from Baton v1 Skill to Baton v2.3 Plugin

## Recommended path

1. Keep Baton v1.8.2 as the final skill-only release.
2. Install Baton v2.3 as an OpenClaw plugin.
3. Enable the plugin so the bundled `skills/baton/SKILL.md` shim loads.
4. Run model discovery through conversation: “Rescan Baton models.”
5. Rebuild the Baton allowlist: “Allow Baton to use these models...”

## Conceptual changes

| v1 skill | v2 plugin |
|---|---|
| Skill carries most orchestration policy in prompt | Tools/services carry orchestration policy |
| Node scripts manage state | Plugin tools manage state conversationally |
| File-based routing from script | `baton_route_model` tool with leases |
| Long SKILL.md references | Tiny SKILL.md shim |
| Agent reasons through model selection | Plugin performs deterministic selection |

## State migration

If you already have `.openclaw/baton/model-allowlist.json`, Baton v2.3 can read the same broad structure. Run:

```text
Show Baton status.
Validate Baton.
```

Then fix any missing tier coverage with:

```text
Assign provider/model to the strong_reasoning tier.
```


## v2.3 rate-limit quotas

Baton now supports rolling request quotas per provider and per model. Existing v2.2 state remains compatible; the router will add `requests` to `runtime/rate-state.json` on first use. Configure persistent limits in plugin config, or use `baton_set_rate_limit` conversationally.

Example:

```text
Set Baton provider openai to max 20 requests per minute and 500 per hour.
Set Baton model anthropic/claude-sonnet to max 10 per minute, 200 per hour, and 2000 per day.
```
