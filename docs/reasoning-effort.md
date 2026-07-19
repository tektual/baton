# Baton reasoning effort policy

Baton v2.12.3 adds adaptive reasoning-effort hints to `baton_route_model`.

When the selected model/provider appears to support controllable reasoning or thinking effort, route results include:

```json
{
  "reasoningEffort": {
    "supported": true,
    "effort": "high",
    "source": "role:planner_orchestrator",
    "parameter": "reasoningEffort",
    "hints": {
      "generic": { "reasoningEffort": "high", "thinkingLevel": "high" }
    }
  },
  "spawnHints": {
    "model": "provider/model",
    "reasoningEffort": "high"
  }
}
```

The main agent should pass these hints into the OpenClaw subagent/model request when that request surface supports reasoning or thinking controls. Baton does not inject hidden model parameters; it returns explicit routing metadata so the caller can apply the correct provider-specific shape.

## Default effort mapping

```json5
{
  reasoningEffort: {
    enabled: true,
    default: "medium",
    highRiskDefault: "max",
    byTier: {
      fast: "low",
      balanced: "medium",
      code: "max",
      long_context: "high",
      strong_reasoning: "high",
      creative: "high",
      multimodal: "medium"
    },
    byRole: {
      planner_orchestrator: "high",
      validator: "high",
      security_reviewer: "max",
      coder: "max",
      automation_agent: "high",
      integration_agent: "high",
      researcher: "medium",
      writer: "medium",
      social_media_manager: "medium",
      designer: "max",
      ux_designer: "max",
      ui_designer: "max",
      product_designer: "max",
      art_director: "max",
      creative_director: "max",
      customer_support_agent: "low"
    }
  }
}
```

High-risk routes, validators, security/compliance reviews, coding, automation, integration, and planning get maximum or high effort. Coding defaults to max. Creative tier defaults to high; designer/UI/UX/product-design/art-direction and generic design-family roles and creative director default to max. Fast/support/content routes stay lower unless the request overrides them.

## Support detection

Baton treats reasoning effort as supported when any of these are true:

- model metadata says `supportsReasoningEffort`, `reasoningEffort`, `supportsThinkingEffort`, or `controllableReasoning` is true;
- capabilities/metadata mention `reasoning_effort`, `thinking_budget`, `thinking_level`, or controllable reasoning;
- the provider/model belongs to a known reasoning-capable family such as OpenAI GPT-5/o3/o4/GPT-OSS, Claude 3.7+/4 thinking families, Gemini 2.5, Qwen3, GLM-5, Kimi K2, Nemotron 3, Nex-AGI, DeepSeek R1/V3, or Hermes 3.

Explicit metadata flags take priority. Set `supportsReasoningEffort:false` or `controllableReasoning:false` on a model entry to force Baton to omit effort hints.

## Provider overrides

Use `providerAliases` when a local/custom provider supports a specific effort parameter:

```json5
{
  reasoningEffort: {
    providerAliases: {
      nvidia3: { supported: true, maxEffort: "max", parameter: "reasoningEffort" },
      localrouter: { supported: true, maxEffort: "high", parameter: "thinkingLevel" }
    }
  }
}
```

Baton maps `max` to `high` in the OpenAI-specific hint because many OpenAI-compatible APIs only accept up to `high`; the generic hint still preserves the Baton policy value.
