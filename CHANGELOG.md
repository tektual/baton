# Changelog

## 2.12.3

- Fixed OpenClaw package metadata by adding `package.json#openclaw.build.openclawVersion` and `pluginSdkVersion`.
- Added `openclaw.compat.minGatewayVersion` and aligned OpenClaw peer/plugin API compatibility to `2026.7.1`.
- Strengthened package validation so future releases fail if OpenClaw build metadata is missing.

## 2.12.2

- Updated default reasoning-effort policy: coding routes and coder role now request `max`; creative tier requests `high`; designer/UI/UX/product-design/art-direction and generic design-family roles and creative director request `max`.


- Renamed npm package to `@tektual/openclaw-plugin-baton`.
- Added package author/maintainer and plugin developer/publisher metadata for `tektual`.
- Added adaptive reasoning-effort policy to `baton_route_model`.
- Route decisions now include `reasoningEffort` and `spawnHints` when the selected model/provider supports controllable reasoning/thinking effort.
- Added config schema for per-tier, per-role, high-risk, provider override, and unsupported-model reasoning effort behaviour.
- Added terminal and chat menu controls for reasoning-effort policy.
- Added `docs/reasoning-effort.md`.

## 2.11.0

- Added release-date enrichment for configs that do not provide explicit model dates. Baton now infers an estimated `releaseDate` with `releaseDateSource`, `releaseDateConfidence`, and `releaseDateEstimated` metadata from known model-family/version patterns, while preserving operator-provided dates.
- Changed the default `long_context` threshold from 100k to 1M tokens. Models below 1M context remain available in other tiers but are no longer auto-suggested or auto-assigned as `long_context` by default.
- Updated metadata diagnostics, docs, examples, and validation coverage for inferred release dates and the 1M long-context policy.

## 2.10.0

- Added documented model metadata schema in `docs/model-metadata.md`, covering release dates, context windows, vision/multimodal flags, capabilities, legacy/deprecated tags, and size hints.
- Added metadata coverage diagnostics to model scans/status/validation so operators can see missing release dates, missing context windows, and missing vision signals.
- Added `autoAssignCapabilityTiers`, `autoAllowCapabilityTierModels`, and `metadataLongContextThreshold` config options.
- During scan/resync, Baton now auto-assigns already allowed long-context and multimodal-capable models into the `long_context` and `multimodal` tiers by default. It does not auto-allow all discovered capability models unless explicitly configured.
- Added validation coverage for metadata diagnostics and capability tier assignment.

## 2.9.0

- Added recency-aware model prioritisation. Baton now scores discovered models by explicit release metadata and current-generation model-family signals, marks the newest configured 20-30% as preferred, and treats older models as fallbacks during routing.
- Added `prioritizeRecentModels` and `modelRecencyPreferredFraction` config options. Defaults: enabled, newest 30% preferred.
- Router candidate ranking now applies a recency penalty so preferred/current models win before fallback/legacy models when capacity and quota are otherwise equal.
- Improved `long_context` and `multimodal` tier detection from metadata and capability arrays, not just model-name regexes.
- Preserved conservative tiering: legacy/deprecated models and known-old reasoning models such as `deepseek-r1` are not auto-promoted to `balanced` or `strong_reasoning`.

## 2.7.0

- Fixed provider-catalog scanning to walk full `models.providers.<provider>.models` lists, including arrays, maps, object entries, catalog/aliases/availableModels, and provider-local model IDs containing `/` or `:`.
- Added validation coverage for provider-local IDs such as `hf.co/Org/Model:Q4_K_M`.

## 2.6.0

- Fixed stale allowlist routing: `baton_route_model` now validates candidates against the current registry and blocks missing providers/models by default.
- Added `baton_resync_models` to rescan and reconcile/prune stale allowlist and tier entries.
- Added default per-route registry validation using current OpenClaw config; live CLI resync remains opt-in for performance.
- Added explicit `modelSelection` note to `baton_plan`: planning does not choose models; call `baton_route_model` per role/task.
- Tightened stale-route handling and deferred broader tier heuristic cleanup to v2.9.0.
- Added docs warning not to mirror Baton `provider/model` refs into OpenClaw config keys without schema-safe handling.

## 2.5.0

- Added in-chat/session interactive Baton menu tools: `baton_chat_menu` and `baton_chat_menu_select`.
- Menu state is persisted per agent/session under `runtime/chat-menu-state.json`.
- Chat menu supports model scan, allow/remove, tier assignment, blocks, quotas, runtime mode, per-agent profile switching, route testing, status, and validation.
- Updated skill shim so agents can open and operate the menu conversationally.


## 2.4.0

- Added dependency-free interactive terminal menu (`scripts/baton-menu.js`).
- Added `npm run menu`, `npm run setup`, and `baton-menu` binary entry.
- Menu supports setup wizard, model scan/rescan, allow/remove, tier assignment, blocks, rolling quotas, runtime mode/concurrency, per-agent profiles, status, and validation.
- Added menu documentation and quickstart example.


## 2.3.0

- Added hard rolling-window request quotas for providers and models.
- Added `baton_set_rate_limit` and `baton_clear_rate_limit` conversational tools.
- Router now refuses candidates that would exceed minute, hour, or day quotas.
- Status now reports quota usage and remaining capacity.
- Rate-state cleanup now persists request events for the last 24 hours for daily quota enforcement.

## 2.2.0 - Production audit hardening

- Fixed plugin runtime version mismatch (`src/index.js` and `BATON_VERSION` now match package/manifest version).
- Wrapped tool execution to support the documented OpenClaw `execute(callId, params)` shape while preserving single-argument compatibility.
- Returned tool results as OpenClaw/MCP-style `content` with `structuredContent` for JSON consumers.
- Added `allowCustomConfigPath` config, default `false`, so conversational model scans cannot read arbitrary local paths unless explicitly enabled by the operator.
- Included `scripts/` in the npm `files` list so package validation scripts are present in packed installs.
- Strengthened package validation for runtime version parity, packaged scripts, safe config-path policy, tool result shape, and execute signature compatibility.

## 2.1.0 - Compatibility and multi-agent improvements

- Added `contracts.tools` and explicit startup activation.
- Removed TypeBox runtime dependency.
- Improved runtime mode persistence.
- Added per-agent model-management support.
- Added provider block/unblock tools.
- Improved stale-lock recovery and package validation.

## 2.0.0 - Initial hybrid plugin release

- Converted Baton from skill-only to plugin + tiny skill shim.
- Added planning, model routing, model management, soft leases, status, and validation tools.
- Added safe JSON/JSONC-ish config parsing without eval/Function.
