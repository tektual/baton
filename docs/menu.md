# Baton interactive menu

Baton ships a dependency-free terminal menu for operators who prefer guided configuration instead of tool calls.

## Start

```bash
npm run menu -- --config /path/to/openclaw.json
# or, after package install
baton-menu --config /path/to/openclaw.json
```

Useful flags:

```bash
--config /path/to/openclaw.json   Scan this OpenClaw config file
--state-dir /path/to/state        Override Baton state directory
--agent-id main                   Edit a per-main-agent profile
--wizard                          Run setup wizard once
--status                          Print status once
--scan                            Rescan models once and exit
--no-live                         Skip live OpenClaw model scan
--allow-undiscovered              Permit manual model refs in this CLI session
```

## Menus

The menu supports:

1. setup wizard;
2. model scan/rescan;
3. model allow/remove;
4. tier assignment;
5. provider/model block and unblock;
6. rolling minute/hour/day rate limits;
7. runtime mode, concurrency, cooldowns, and route testing;
8. per-agent profiles;
9. status and validation.

## State compatibility

The menu uses the same state files as the plugin tools under `.openclaw/baton` or the configured Baton state directory. Changes made through the menu and changes made through conversation are interchangeable.

## Rate-limit behaviour

Provider/model quotas configured in the menu are enforced by `baton_route_model` when leases are enabled. All main agents sharing the same Baton state directory share the same quota counters.
