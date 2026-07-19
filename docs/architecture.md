# Baton v2.3 Architecture

Baton v2.3 is a non-capability OpenClaw plugin that registers agent tools and ships a small skill. The plugin owns runtime logic; the skill only tells the model when to call Baton tools.

## Flow

```text
User request
  ↓
Tiny Baton skill shim
  ↓
baton_plan
  ↓
route workers with baton_route_model
  ↓
main agent uses OpenClaw sessions_spawn/subagents
  ↓
baton_release_lease
  ↓
final answer
```

## Why the plugin does not call `sessions_spawn` directly

OpenClaw session tools are normally exposed to the agent runtime. Keeping `sessions_spawn` calls in the agent preserves OpenClaw's native session policy, permissions, context modes, and tool availability. Baton provides deterministic planning and routing, while OpenClaw remains the session executor.

## Role families

Baton plans across role families instead of a fixed dev-only taxonomy:

- Development: coder, reviewer, security reviewer, QA.
- Research: researcher, analyst, synthesiser.
- Content: writer, editor, creative director.
- Social/marketing: social media manager, community manager, growth marketer, paid ads, lifecycle/email.
- Business: product manager, account manager, sales ops, customer support.
- Data: data analyst, BI analyst.
- Agentic: AI agent, browser agent, tool operator, automation agent, integration agent.
- Safety: validator, compliance reviewer, brand safety reviewer.

## Rate-limit strategy

Baton uses soft leases plus hard rolling-window request quotas to avoid local stampedes when multiple main agents share providers/models. Quotas can be configured per provider and per model for minute/hour/day windows. Baton cannot guarantee provider-side quota success, but it refuses local routes that would exceed configured quotas and records cooldowns after timeouts or 429s.

## Blocking semantics

`baton_block_model` blocks exactly one full Baton model ref (`provider/model`). It does not wildcard across providers or model-name aliases. For example, blocking `nvidia3/nvidia/nemotron-3-ultra-550b-a55b` does not block `nvidia/nemotron-3-ultra-550b-a55b:free`, because those are different provider/model refs. To block all models behind a provider, use `baton_block_provider` with the provider prefix, for example `nvidia3`.

## Model scan diagnostics

`baton_scan_models`, `baton_resync_models`, `baton_status`, and `baton_validate` include registry diagnostics with total model count, provider count, provider breakdown, and scan sources. This is intended to make thin config scans obvious: if only agent-default models were ingested, the provider breakdown will show very few providers and a low total count.
