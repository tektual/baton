import { planTask } from '../services/planner.js';
import { ensureFreshRegistry, loadAllowlist, normalizeAllowlist, normalizeModelRef, reconcileAllowlists, registryModelSet, saveAllowlist, scanModels, unavailableModelReason } from '../services/models.js';
import { routeModel, releaseLease, emptyRateState, quotaReport } from '../services/router.js';
import { getRuntimeConfig, normalizeRateLimits, normalizeWindowLimit, nowIso, paths, readJson, writeJson, BATON_VERSION } from '../services/state.js';
import { openChatMenu, selectChatMenu } from '../services/chat-menu.js';


const Type = {
  String: (opts = {}) => ({ type: 'string', ...opts }),
  Boolean: (opts = {}) => ({ type: 'boolean', ...opts }),
  Number: (opts = {}) => ({ type: 'number', ...opts }),
  Literal: (value) => ({ const: value }),
  Optional: (schema) => ({ ...schema, optional: true }),
  Array: (items) => ({ type: 'array', items }),
  Union: (schemas) => ({ anyOf: schemas.map((s) => stripOptional(s)) }),
  Object: (props) => {
    const properties = {};
    const required = [];
    for (const [key, schema] of Object.entries(props)) {
      const { optional, ...clean } = schema || {};
      properties[key] = clean;
      if (!optional) required.push(key);
    }
    const out = { type: 'object', additionalProperties: false, properties };
    if (required.length) out.required = required;
    return out;
  }
};
function stripOptional(schema) { const { optional, ...clean } = schema || {}; return clean; }

const modeEnum = ['quick', 'standard', 'careful', 'cheap', 'high-confidence', 'creative', 'private', 'rate-safe'];
const tierEnum = ['fast', 'balanced', 'code', 'long_context', 'strong_reasoning', 'creative', 'multimodal'];
const effortEnum = ['none', 'minimal', 'low', 'medium', 'high', 'max', 'auto'];

export function registerBatonTools(api) {
  for (const tool of createTools(api)) registerToolCompat(api, tool);
}

function registerToolCompat(api, tool) {
  // Newer OpenClaw surfaces expose registerTool/registerAgentTool; tool-plugin SDK can also wrap this list.
  const compatible = { ...tool, parameters: tool.parameters || tool.input, input: tool.input || tool.parameters };
  if (typeof api.registerTool === 'function') return api.registerTool(compatible);
  if (typeof api.registerAgentTool === 'function') return api.registerAgentTool(compatible);
  if (api.tools && typeof api.tools.register === 'function') return api.tools.register(compatible);
  throw new Error('Baton could not register tools: unsupported OpenClaw plugin API surface.');
}

function createTools(api) {
  return [
    tool('baton_plan', 'Plan a user task using Baton Planner-Orchestrator. Call first for Baton-handled tasks.', Type.Object({
      objective: Type.String(),
      mode: Type.Optional(Type.Union(modeEnum.map((v) => Type.Literal(v)))),
      risk: Type.Optional(Type.Union([Type.Literal('low'), Type.Literal('medium'), Type.Literal('high')])),
      workloadClass: Type.Optional(Type.String()),
      finalOutputShape: Type.Optional(Type.String()),
      highRisk: Type.Optional(Type.Boolean()),
      selectModels: Type.Optional(Type.Boolean())
    }), async (args) => planTask(api, args)),

    tool('baton_route_model', 'Select an allowed model for a Baton role/tier with provider/model soft rate-limit leasing.', Type.Object({
      role: Type.Optional(Type.String()),
      tier: Type.Optional(Type.Union(tierEnum.map((v) => Type.Literal(v)))),
      taskName: Type.Optional(Type.String()),
      agentId: Type.Optional(Type.String()),
      avoidProvider: Type.Optional(Type.String()),
      avoidModel: Type.Optional(Type.String()),
      lease: Type.Optional(Type.Boolean()),
      risk: Type.Optional(Type.Union([Type.Literal('low'), Type.Literal('medium'), Type.Literal('high')])),
      highRisk: Type.Optional(Type.Boolean()),
      reasoningEffort: Type.Optional(Type.Union(effortEnum.map((v) => Type.Literal(v))))
    }), async (args) => routeModel(api, args)),

    tool('baton_release_lease', 'Release a Baton model lease and optionally record success, timeout, or rate-limit outcome.', Type.Object({
      leaseId: Type.String(),
      outcome: Type.Optional(Type.Union([Type.Literal('ok'), Type.Literal('fail'), Type.Literal('timeout'), Type.Literal('429'), Type.Literal('rate_limit')]))
    }), async (args) => releaseLease(api, args)),

    tool('baton_scan_models', 'Rescan OpenClaw configured/live models and update the Baton model registry.', Type.Object({
      configPath: Type.Optional(Type.String()),
      live: Type.Optional(Type.Boolean()),
      write: Type.Optional(Type.Boolean()),
      reconcile: Type.Optional(Type.Boolean())
    }), async (args) => scanModels(api, { ...args, write: args.write !== false, reconcile: args.reconcile !== false })),

    tool('baton_resync_models', 'Rescan models and reconcile/prune stale Baton allowlist and tier entries against the current registry.', Type.Object({
      configPath: Type.Optional(Type.String()),
      live: Type.Optional(Type.Boolean()),
      prune: Type.Optional(Type.Boolean())
    }), async (args) => {
      const registry = await scanModels(api, { ...args, write: true, reconcile: args.prune !== false });
      const reconcile = await reconcileAllowlists(api, registry, { prune: args.prune !== false });
      return { ok: true, registryCount: (registry.models || []).length, scannedAt: registry.scannedAt, diagnostics: registry.diagnostics || null, providerBreakdown: registry.providerBreakdown || {}, reconcile };
    }),

    tool('baton_list_models', 'List Baton discovered, allowed, blocked, and tier-assigned models.', Type.Object({ agentId: Type.Optional(Type.String()) }), async (args) => {
      const p = paths(api, args.agentId || 'global');
      const registry = await readJson(p.registry, { models: [] });
      const allowlist = await loadAllowlist(api, args.agentId || 'global');
      return {
        ok: true,
        discovered: registry.models || [],
        allowedModels: allowlist.models,
        blockedModels: allowlist.blockedModels,
        blockedProviders: allowlist.blockedProviders,
        tiers: allowlist.tiers,
        roles: allowlist.roles
      };
    }),

    tool('baton_allow_model', 'Allow Baton to use a model, optionally assigning it to one or more routing tiers. Use agentId for per-main-agent allowlists.', Type.Object({
      model: Type.String(),
      tiers: Type.Optional(Type.Array(Type.Union(tierEnum.map((v) => Type.Literal(v))))),
      agentId: Type.Optional(Type.String()),
      write: Type.Optional(Type.Boolean())
    }), async (args) => mutateAllowlist(api, args.agentId, async (allow) => {
      const ref = requireModelRef(args.model);
      await ensureModelMayBeAllowed(api, ref);
      if (!allow.models.includes(ref)) allow.models.push(ref);
      allow.blockedModels = allow.blockedModels.filter((m) => m !== ref);
      for (const tier of args.tiers || []) if (!allow.tiers[tier].models.includes(ref)) allow.tiers[tier].models.push(ref);
      return { ok: true, model: ref, allowedModels: allow.models, tiers: allow.tiers };
    }, args.write)),

    tool('baton_remove_model', 'Remove a model from Baton allowlist and all routing tiers. Use agentId for per-main-agent allowlists.', Type.Object({ model: Type.String(), agentId: Type.Optional(Type.String()), write: Type.Optional(Type.Boolean()) }), async (args) => mutateAllowlist(api, args.agentId, async (allow) => {
      const ref = requireModelRef(args.model);
      allow.models = allow.models.filter((m) => m !== ref);
      allow.blockedModels = allow.blockedModels.filter((m) => m !== ref);
      for (const tier of Object.keys(allow.tiers)) allow.tiers[tier].models = allow.tiers[tier].models.filter((m) => m !== ref);
      return { ok: true, removed: ref, allowedModels: allow.models, tiers: allow.tiers };
    }, args.write)),

    tool('baton_block_model', 'Block a Baton model from routing.', Type.Object({ model: Type.String(), agentId: Type.Optional(Type.String()), write: Type.Optional(Type.Boolean()) }), async (args) => mutateAllowlist(api, args.agentId, async (allow) => {
      const ref = requireModelRef(args.model);
      if (!allow.blockedModels.includes(ref)) allow.blockedModels.push(ref);
      return { ok: true, blockedModels: allow.blockedModels };
    }, args.write)),

    tool('baton_unblock_model', 'Unblock a Baton model.', Type.Object({ model: Type.String(), agentId: Type.Optional(Type.String()), write: Type.Optional(Type.Boolean()) }), async (args) => mutateAllowlist(api, args.agentId, async (allow) => {
      const ref = requireModelRef(args.model);
      allow.blockedModels = allow.blockedModels.filter((m) => m !== ref);
      return { ok: true, blockedModels: allow.blockedModels };
    }, args.write)),

    tool('baton_block_provider', 'Block every model from a provider, for example during rate-limit pressure.', Type.Object({ provider: Type.String(), agentId: Type.Optional(Type.String()), write: Type.Optional(Type.Boolean()) }), async (args) => mutateAllowlist(api, args.agentId, async (allow) => {
      const provider = sanitizeProvider(args.provider);
      if (!allow.blockedProviders.includes(provider)) allow.blockedProviders.push(provider);
      return { ok: true, blockedProviders: allow.blockedProviders };
    }, args.write)),

    tool('baton_unblock_provider', 'Unblock a provider.', Type.Object({ provider: Type.String(), agentId: Type.Optional(Type.String()), write: Type.Optional(Type.Boolean()) }), async (args) => mutateAllowlist(api, args.agentId, async (allow) => {
      const provider = sanitizeProvider(args.provider);
      allow.blockedProviders = allow.blockedProviders.filter((p) => p !== provider);
      return { ok: true, blockedProviders: allow.blockedProviders };
    }, args.write)),

    tool('baton_assign_tier', 'Assign or unassign an allowed model to a Baton routing tier. Use agentId for per-main-agent allowlists.', Type.Object({
      model: Type.String(),
      tier: Type.Union(tierEnum.map((v) => Type.Literal(v))),
      action: Type.Optional(Type.Union([Type.Literal('add'), Type.Literal('remove')])),
      agentId: Type.Optional(Type.String()),
      write: Type.Optional(Type.Boolean())
    }), async (args) => mutateAllowlist(api, args.agentId, async (allow) => {
      const ref = requireModelRef(args.model);
      if ((args.action || 'add') === 'remove') allow.tiers[args.tier].models = allow.tiers[args.tier].models.filter((m) => m !== ref);
      else {
        await ensureModelMayBeAllowed(api, ref);
        if (!allow.models.includes(ref)) allow.models.push(ref);
        if (!allow.tiers[args.tier].models.includes(ref)) allow.tiers[args.tier].models.push(ref);
      }
      return { ok: true, tier: args.tier, models: allow.tiers[args.tier].models };
    }, args.write)),

    tool('baton_set_mode', 'Set Baton runtime default mode in Baton state. Plugin config remains the source of startup defaults.', Type.Object({ mode: Type.Union(modeEnum.map((v) => Type.Literal(v))) }), async (args) => {
      const cfg = { ...(await getRuntimeConfig(api)), defaultMode: args.mode, updatedAt: nowIso() };
      await writeJson(paths(api).config, cfg);
      return { ok: true, mode: args.mode, note: 'Runtime state updated. For persistent startup config, also set plugins.entries.baton.config.defaultMode.' };
    }),

    tool('baton_set_rate_limit', 'Set a hard rolling request quota for a provider or model. Windows are rolling minute/hour/day counts shared by all main agents using the same Baton state.', Type.Object({
      scope: Type.Union([Type.Literal('provider'), Type.Literal('model')]),
      name: Type.String(),
      minute: Type.Optional(Type.Number({ minimum: 0 })),
      hour: Type.Optional(Type.Number({ minimum: 0 })),
      day: Type.Optional(Type.Number({ minimum: 0 }))
    }), async (args) => {
      const cfg = await getRuntimeConfig(api);
      const limit = normalizeWindowLimit(args);
      if (!limit.minute && !limit.hour && !limit.day) throw new Error('At least one of minute, hour, or day must be greater than zero.');
      const rateLimits = normalizeRateLimits(cfg.rateLimits);
      const key = args.scope === 'model' ? requireModelRef(args.name) : sanitizeProvider(args.name);
      if (args.scope === 'model') rateLimits.models[key] = limit;
      else rateLimits.providers[key] = limit;
      await writeJson(paths(api).config, { ...cfg, rateLimits, updatedAt: nowIso() });
      return { ok: true, scope: args.scope, name: key, limit, rateLimits, note: 'Quota uses rolling windows and is enforced by baton_route_model when lease is enabled.' };
    }),

    tool('baton_clear_rate_limit', 'Clear a provider or model rolling request quota.', Type.Object({
      scope: Type.Union([Type.Literal('provider'), Type.Literal('model')]),
      name: Type.String()
    }), async (args) => {
      const cfg = await getRuntimeConfig(api);
      const rateLimits = normalizeRateLimits(cfg.rateLimits);
      const key = args.scope === 'model' ? requireModelRef(args.name) : sanitizeProvider(args.name);
      if (args.scope === 'model') delete rateLimits.models[key];
      else delete rateLimits.providers[key];
      await writeJson(paths(api).config, { ...cfg, rateLimits, updatedAt: nowIso() });
      return { ok: true, cleared: { scope: args.scope, name: key }, rateLimits };
    }),


    tool('baton_chat_menu', 'Open Baton interactive menu inside an agent chat/session. Returns a numbered menu the agent can show to the user.', Type.Object({
      agentId: Type.Optional(Type.String()),
      sessionId: Type.Optional(Type.String()),
      section: Type.Optional(Type.Union([Type.Literal('main'), Type.Literal('models'), Type.Literal('tiers'), Type.Literal('blocks'), Type.Literal('quotas'), Type.Literal('mode'), Type.Literal('agent')]))
    }), async (args) => openChatMenu(api, args)),

    tool('baton_chat_menu_select', 'Handle a user selection or value for the active Baton chat/session menu.', Type.Object({
      selection: Type.String(),
      value: Type.Optional(Type.String()),
      agentId: Type.Optional(Type.String()),
      sessionId: Type.Optional(Type.String())
    }), async (args) => selectChatMenu(api, args)),

    tool('baton_status', 'Show Baton readiness, model registry, allowlist tier coverage, active leases, and config summary.', Type.Object({ agentId: Type.Optional(Type.String()) }), async (args) => {
      const p = paths(api, args.agentId || 'global');
      const registry = await readJson(p.registry, { models: [] });
      const allowlist = await loadAllowlist(api, args.agentId || 'global');
      const cfg = await getRuntimeConfig(api);
      const rate = await readJson(p.rateState, emptyRateState());
      return {
        ok: true,
        version: BATON_VERSION,
        config: cfg,
        stateDir: p.root,
        discoveredCount: (registry.models || []).length,
        registryDiagnostics: registry.diagnostics || null,
        providerBreakdown: registry.providerBreakdown || {},
        allowedCount: allowlist.models.length,
        tierCoverage: Object.fromEntries(Object.entries(allowlist.tiers).map(([k, v]) => [k, (v.models || []).length])),
        activeLeases: (rate.leases || []).length,
        recentRequestEvents: (rate.requests || []).length,
        quotaUsage: quotaReport(rate, cfg),
        cooldowns: rate.cooldowns || {}
      };
    }),

    tool('baton_validate', 'Validate Baton plugin runtime state and return actionable setup issues.', Type.Object({ agentId: Type.Optional(Type.String()) }), async (args) => {
      const p = paths(api, args.agentId || 'global');
      const storedRegistry = await readJson(p.registry, null);
      const allowlist = await loadAllowlist(api, args.agentId || 'global');
      const issues = [];
      const warnings = [];
      if (!storedRegistry) issues.push('No model registry found. Run baton_scan_models or baton_resync_models.');
      if (!allowlist.models.length) issues.push('No allowed models. Use baton_allow_model or run setup.');
      const mustHave = ['balanced', 'strong_reasoning'];
      for (const tier of mustHave) if (!allowlist.tiers[tier]?.models?.length) issues.push(`Critical tier ${tier} has no models.`);
      const registry = await ensureFreshRegistry(api);
      const known = registryModelSet(registry);
      for (const model of allowlist.models) {
        if (!model.includes('/')) issues.push(`Invalid model ref ${model}; expected provider/model.`);
        else if (!known.has(model)) issues.push(`Allowed model ${model} is not present in the current model registry; run baton_resync_models or remove it.`);
      }
      for (const [tier, cfg] of Object.entries(allowlist.tiers || {})) {
        for (const model of cfg.models || []) if (!known.has(model)) issues.push(`Tier ${tier} references stale model ${model}.`);
      }
      const coverage = registry.diagnostics?.metadataCoverage || null;
      if (coverage) {
        if (coverage.missingReleaseDate > 0) warnings.push(`${coverage.missingReleaseDate}/${coverage.total} discovered models are missing releaseDate metadata; recency ranking will use name heuristics for them.`);
        if (coverage.missingContextWindow > 0) warnings.push(`${coverage.missingContextWindow}/${coverage.total} discovered models are missing contextWindow metadata; long_context detection may be incomplete.`);
        if (coverage.missingVisionSignal > 0) warnings.push(`${coverage.missingVisionSignal}/${coverage.total} discovered models have no vision/multimodal signal; multimodal tier will remain sparse unless metadata is added.`);
        if (coverage.longContextEligible > 0 && !(allowlist.tiers.long_context?.models || []).length) warnings.push(`${coverage.longContextEligible} discovered models meet the long_context threshold, but the long_context tier is empty. Run baton_resync_models or apply suggested tiers after allowing models.`);
      }
      return { ok: issues.length === 0, issues, warnings, stateDir: p.root, registryCount: (registry.models || []).length, registryDiagnostics: registry.diagnostics || null, providerBreakdown: registry.providerBreakdown || {} };
    })
  ];
}

function tool(name, description, schema, run) {
  return {
    name,
    label: name.replace(/^baton_/, '').replaceAll('_', ' '),
    description,
    input: schema,
    parameters: schema,
    async execute(callIdOrArgs, maybeArgs) {
      const args = maybeArgs && typeof maybeArgs === 'object' ? maybeArgs : (callIdOrArgs && typeof callIdOrArgs === 'object' ? callIdOrArgs : {});
      const result = await run(args);
      return toToolResult(result);
    }
  };
}

function toToolResult(result) {
  if (result && Array.isArray(result.content)) return result;
  return {
    content: [{ type: 'text', text: JSON.stringify(result ?? null, null, 2) }],
    structuredContent: result ?? null
  };
}

async function mutateAllowlist(api, agentId = 'global', mutate, write = true) {
  const id = agentId || 'global';
  const allow = normalizeAllowlist(await loadAllowlist(api, id));
  const result = await mutate(allow);
  if (write !== false) await saveAllowlist(api, allow, id);
  return { ...result, agentId: id };
}

async function ensureModelMayBeAllowed(api, ref) {
  const cfg = await getRuntimeConfig(api);
  if (cfg.allowUndiscoveredModels) return;
  const registry = await readJson(paths(api).registry, null);
  const known = new Set((registry?.models || []).map((m) => m.ref));
  if (!registry || !known.size) throw new Error(`Model registry is empty. Run baton_scan_models before allowing ${ref}, or set allowUndiscoveredModels=true.`);
  if (!known.has(ref)) throw new Error(`Model ${ref} was not discovered in OpenClaw config/live models. Run baton_scan_models or set allowUndiscoveredModels=true.`);
}

function requireModelRef(model) {
  const ref = normalizeModelRef(String(model || '').trim());
  if (!ref || !ref.includes('/')) throw new Error(`Invalid model ref "${model}". Expected provider/model.`);
  return ref;
}

function sanitizeProvider(provider) {
  const p = String(provider || '').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(p)) throw new Error(`Invalid provider "${provider}".`);
  return p;
}
