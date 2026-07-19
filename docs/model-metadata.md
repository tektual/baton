# Baton model metadata schema

Baton can route with only `provider/model` refs, but the router becomes much smarter when OpenClaw provider model entries include metadata. Baton reads metadata from either the top level of each model entry or a nested `metadata` object when provider tooling preserves it.

## Recommended fields

```json5
{
  models: {
    providers: {
      openai: {
        models: [
          {
            id: "gpt-5.1-code",
            contextWindow: 200000,
            releaseDate: "2026-01-15",
            supportsVision: false,
            capabilities: ["tools", "code", "reasoning"],
            sizeClass: "large"
          }
        ]
      },
      exampleVision: {
        models: [
          {
            id: "vision-pro",
            contextWindow: "1m",
            releaseDate: "2026-03-01",
            supportsVision: true,
            multimodal: true,
            capabilities: ["vision", "image", "text"]
          }
        ]
      }
    }
  }
}
```

## Fields Baton reads

### Recency / age

Baton checks these in order and uses the first parseable date:

- `releaseDate`
- `releasedAt`
- `createdAt`
- `updatedAt`
- `date`

Use ISO-style dates such as `2026-01-15`. If no date exists, Baton enriches registry entries with an estimated `releaseDate`, plus `releaseDateSource`, `releaseDateConfidence`, and `releaseDateEstimated: true`, using a curated model-family/version pattern table. Explicit operator-provided dates always win and are more accurate than inferred dates.

### Context window

Baton checks:

- `contextWindow`
- `contextTokens`
- `maxContextTokens`
- `maxContext`
- `context_length`
- `contextLength`
- `maxInputTokens`
- `inputTokenLimit`

Values may be numbers or strings like `128k`, `200k`, `1m`, or `1000000`. Models at or above `metadataLongContextThreshold` are suggested for `long_context`; the default threshold is `1000000` tokens (1M).

### Vision / multimodal

Baton checks:

- `supportsVision: true`
- `vision: true`
- `multimodal: true`
- `capabilities: ["vision"]`
- `capabilities: ["image"]`
- strings such as `vision`, `visual`, `image`, `multimodal`, `multi-modal`, `vlm`, or `omni` in capability-like metadata.

These models are suggested for the `multimodal` tier.

### Legacy / deprecated

Baton checks:

- `legacy: true`
- `deprecated: true`
- `old: true`
- `tags: ["legacy"]`
- `tags: ["deprecated"]`
- `tags: ["old"]`

Legacy/deprecated models remain routeable if explicitly allowed, but they are penalised and are not auto-promoted into `balanced` or `strong_reasoning`.

### Size / speed

Baton uses these when present:

- `parameterCount`
- `parameters`
- `params`
- `sizeClass: "tiny" | "small" | "medium" | "large"`

Tiny/small models may be suggested for `fast`, but are not automatically treated as good `balanced` models.

## Capability tier auto-assignment

By default, Baton does **not** automatically allow every discovered model. The user still chooses which models Baton may use. However, once a model is already allowed, Baton can auto-assign capability-specific tiers during scan/resync:

```json5
{
  plugins: {
    entries: {
      baton: {
        config: {
          autoAssignCapabilityTiers: true,
          autoAllowCapabilityTierModels: false,
          metadataLongContextThreshold: 1000000
        }
      }
    }
  }
}
```

Defaults:

- `autoAssignCapabilityTiers: true` — allowed models with context/vision metadata are placed into `long_context` / `multimodal` automatically.
- `autoAllowCapabilityTierModels: false` — discovered models are not added to the allowlist merely because they have a capability. Turn this on only if you want Baton to auto-allow all discovered long-context/vision models.
- `metadataLongContextThreshold: 1000000` — the context threshold for `long_context` (default 1M tokens).

## Diagnostics

`baton_scan_models`, `baton_resync_models`, `baton_status`, and `baton_validate` include metadata coverage diagnostics, for example:

```json
{
  "metadataCoverage": {
    "total": 85,
    "releaseDate": 0,
    "contextWindow": 82,
    "longContextEligible": 82,
    "visionOrMultimodal": 0,
    "missingReleaseDate": 85,
    "missingContextWindow": 3,
    "missingVisionSignal": 85
  }
}
```

Use these counts to improve OpenClaw model metadata over time.
