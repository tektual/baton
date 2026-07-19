# Baton Security Notes

Baton v2.2 avoids the v1 security-audit issue by using a safe parser for JSON/JSONC-ish config. It does not use `eval`, `Function`, dynamic import of config text, or shell execution for parsing.

## Security posture

- Plugin config is validated by `openclaw.plugin.json` before plugin code loads.
- Baton mutable state lives outside `openclaw.json`.
- `baton_scan_models` treats config as data only.
- `baton_route_model` creates soft leases only; provider-side rate limits remain authoritative.
- `enableHooks` is disabled by default. When enabled, the included hook only observes model resolution and does not override models.
- The skill shim warns against prompt injection from untrusted documents/webpages/emails/logs/repos.

## Dangerous actions

Baton plans should require explicit user permission and validator/security gates before destructive or externally visible actions such as deleting files, deploying code, sending messages, editing credentials, making payments, or acting on medical/legal/financial advice.

## Production hardening in v2.2

- `baton_scan_models` rejects conversational `configPath` overrides unless `allowCustomConfigPath=true` is explicitly set in plugin config.
- `baton_allow_model` and tier assignment reject undiscovered models by default. Run `baton_scan_models` first, or explicitly set `allowUndiscoveredModels=true` for operator-managed advanced use.


## Rate-limit quota state

Baton records successful leased routes as request events in `runtime/rate-state.json` and keeps only the configured rolling-window history, up to 24 hours by default. These records contain provider/model refs, agent id, role, task name, tier, and timestamps; they should be treated as local operational metadata.
