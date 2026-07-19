import { appendJsonl, getRuntimeConfig, newId, nowIso, paths, readJson, withStateLock, writeJson } from './state.js';
import { ensureFreshRegistry, fallbackForTier, loadAllowlist, unavailableModelReason } from './models.js';

const WINDOW_MS = { minute: 60_000, hour: 3_600_000, day: 86_400_000 };

export async function routeModel(api, request) {
  return withStateLock(api, 'rate-state', async () => {
    const cfg = await getRuntimeConfig(api);
    const agentId = request.agentId || 'global';
    const allowlist = await loadAllowlist(api, agentId);
    const registry = await ensureFreshRegistry(api);
    const tier = resolveTier(allowlist, request);
    const chain = tierChain(allowlist, tier);
    const rateState = cleanupRateState(await readJson(paths(api).rateState, emptyRateState()), cfg);
    const candidates = candidateModels(allowlist, chain, request);
    const ranked = rankCandidates(candidates, rateState, cfg, request, registry);
    const selected = ranked.find((c) => c.available);
    if (!selected) {
      return { ok: false, reason: 'no_available_model', tier, chain, candidates: ranked.map(stripCandidate) };
    }
    const reasoningEffort = selectReasoningEffort(selected.model, selected.registryMetadata || {}, cfg, request, tier);
    let lease = null;
    const shouldLease = request.lease !== false;
    if (shouldLease) {
      const requestId = newId('req');
      lease = {
        id: newId('lease'),
        requestId,
        model: selected.model,
        provider: selected.provider,
        agentId,
        role: request.role || 'worker',
        taskName: request.taskName || request.task || 'task',
        tier,
        reasoningEffort,
        createdAt: nowIso(),
        expiresAt: new Date(Date.now() + cfg.leaseTtlMs).toISOString()
      };
      rateState.leases.push(lease);
      rateState.requests.push({
        id: requestId,
        ts: nowIso(),
        model: selected.model,
        provider: selected.provider,
        agentId,
        role: lease.role,
        taskName: lease.taskName,
        tier,
        reasoningEffort
      });
      await writeJson(paths(api).rateState, rateState);
    }
    const decision = {
      ok: true,
      selectedModel: selected.model,
      provider: selected.provider,
      requestedTier: tier,
      tierChain: chain,
      role: request.role || 'worker',
      taskName: request.taskName || request.task || 'task',
      leaseId: lease?.id || null,
      requestCounted: shouldLease,
      reason: selected.reason,
      quota: selected.quota,
      reasoningEffort,
      spawnHints: buildSpawnHints(selected.model, reasoningEffort),
      candidates: ranked.map(stripCandidate).slice(0, 8)
    };
    if (cfg.auditLedger) await appendJsonl(paths(api).ledger, { ts: nowIso(), type: 'route', ...decision });
    return decision;
  });
}

export async function releaseLease(api, args) {
  return withStateLock(api, 'rate-state', async () => {
    const cfg = await getRuntimeConfig(api);
    const p = paths(api).rateState;
    const state = cleanupRateState(await readJson(p, emptyRateState()), cfg);
    const lease = state.leases.find((l) => l.id === args.leaseId);
    state.leases = state.leases.filter((l) => l.id !== args.leaseId);
    if (lease && ['429', 'rate_limit'].includes(String(args.outcome))) {
      state.cooldowns[lease.provider] = { until: new Date(Date.now() + cfg.cooldownMsAfter429).toISOString(), reason: '429' };
      state.cooldowns[lease.model] = { until: new Date(Date.now() + cfg.cooldownMsAfter429).toISOString(), reason: '429' };
    }
    if (lease && String(args.outcome) === 'timeout') {
      state.cooldowns[lease.model] = { until: new Date(Date.now() + cfg.cooldownMsAfterTimeout).toISOString(), reason: 'timeout' };
    }
    await writeJson(p, state);
    if (cfg.auditLedger) await appendJsonl(paths(api).ledger, { ts: nowIso(), type: 'release', leaseId: args.leaseId, outcome: args.outcome || 'ok', leaseFound: Boolean(lease) });
    return { ok: true, released: Boolean(lease), leaseId: args.leaseId };
  });
}

export function emptyRateState() {
  return { version: 3, leases: [], cooldowns: {}, requests: [] };
}

export function quotaReport(state, cfg) {
  const now = Date.now();
  const providers = Object.fromEntries(Object.entries(cfg.rateLimits.providers || {}).map(([provider, limits]) => [provider, usageFor('provider', provider, limits, state.requests || [], now)]));
  const models = Object.fromEntries(Object.entries(cfg.rateLimits.models || {}).map(([model, limits]) => [model, usageFor('model', model, limits, state.requests || [], now)]));
  return { providers, models };
}

function resolveTier(allowlist, request) {
  if (request.tier) return request.tier;
  const role = request.role && allowlist.roles?.[request.role];
  if (role?.preferredTier) return role.preferredTier;
  return 'balanced';
}

function tierChain(allowlist, tier) {
  const seen = new Set();
  const out = [];
  let cur = tier || 'balanced';
  while (cur && !seen.has(cur)) {
    seen.add(cur); out.push(cur);
    cur = allowlist.tiers?.[cur]?.fallback ?? fallbackForTier(cur);
  }
  return out;
}

function candidateModels(allowlist, chain, request) {
  const fromTiers = chain.flatMap((t) => allowlist.tiers?.[t]?.models || []);
  const base = fromTiers.length ? fromTiers : allowlist.models || [];
  const blockedProviders = new Set(allowlist.blockedProviders || []);
  const blockedModels = new Set(allowlist.blockedModels || []);
  return [...new Set(base)].filter((m) => {
    const provider = m.split('/')[0];
    if (blockedModels.has(m) || blockedProviders.has(provider)) return false;
    if (request.avoidModel && request.avoidModel === m) return false;
    if (request.avoidProvider && request.avoidProvider === provider) return false;
    return true;
  });
}

function rankCandidates(models, state, cfg, request, registry) {
  const registryByRef = new Map((registry?.models || []).map((m) => [m.ref, m]));
  return models.map((model, idx) => {
    const provider = model.split('/')[0];
    const registryEntry = registryByRef.get(model) || null;
    const registryMeta = registryEntry?.metadata || {};
    const recencyPenalty = modelRecencyPenalty(registryMeta);
    const providerLeases = state.leases.filter((l) => l.provider === provider).length;
    const modelLeases = state.leases.filter((l) => l.model === model).length;
    const providerCooldown = cooldownActive(state, provider);
    const modelCooldown = cooldownActive(state, model);
    const quota = quotaAvailability(state, cfg, provider, model);
    const registryBlock = unavailableModelReason(model, registry, cfg);
    const capacityAvailable = !providerCooldown && !modelCooldown && providerLeases < cfg.maxConcurrentPerProvider && modelLeases < cfg.maxConcurrentPerModel && quota.available;
    const available = !registryBlock && capacityAvailable;
    const quotaPenalty = quota.available ? quota.pressure * 50 : 2000;
    const registryPenalty = registryBlock ? 5000 : 0;
    const score = idx + providerLeases * 10 + modelLeases * 20 + quotaPenalty + registryPenalty + recencyPenalty + (providerCooldown ? 1000 : 0) + (modelCooldown ? 1000 : 0);
    const effortPreview = selectReasoningEffort(model, registryMeta, cfg, request, request.tier || null);
    return { model, provider, available, score, providerLeases, modelLeases, providerCooldown, modelCooldown, registryBlock, quota, recency: registryMeta.batonRecency || null, reasoningEffort: effortPreview, registryMetadata: registryMeta, reason: available ? `Selected from ${request.tier || request.role || 'requested'} route with active capacity, quota, live registry presence, recency priority, and reasoning-effort policy.` : blockedReason(providerCooldown, modelCooldown, quota, registryBlock) };
  }).sort((a, b) => a.score - b.score);
}


function modelRecencyPenalty(metadata = {}) {
  const bucket = metadata?.batonRecency?.bucket;
  if (bucket === 'preferred') return 0;
  if (bucket === 'fallback') return 250;
  if (bucket === 'legacy') return 1500;
  return 50;
}

function blockedReason(providerCooldown, modelCooldown, quota, registryBlock) {
  if (registryBlock) return `Registry blocked: ${registryBlock}`;
  if (providerCooldown || modelCooldown) return 'Capacity/cooldown blocked.';
  if (!quota.available) return `Quota blocked: ${quota.blockedBy.map((b) => `${b.scope}:${b.window}`).join(', ')}`;
  return 'Capacity/cooldown blocked.';
}

function quotaAvailability(state, cfg, provider, model) {
  const requests = state.requests || [];
  const now = Date.now();
  const providerLimit = cfg.rateLimits.providers?.[provider] || {};
  const modelLimit = cfg.rateLimits.models?.[model] || {};
  const providerUsage = usageFor('provider', provider, providerLimit, requests, now);
  const modelUsage = usageFor('model', model, modelLimit, requests, now);
  const blockedBy = [...blockedWindows('provider', providerUsage), ...blockedWindows('model', modelUsage)];
  const pressures = [...Object.values(providerUsage), ...Object.values(modelUsage)].filter((v) => v?.limit > 0).map((v) => v.used / v.limit);
  return { available: blockedBy.length === 0, blockedBy, provider: providerUsage, model: modelUsage, pressure: pressures.length ? Math.max(...pressures) : 0 };
}

function usageFor(scope, key, limits, requests, now) {
  const match = (r) => scope === 'provider' ? r.provider === key : r.model === key;
  const out = {};
  for (const [window, ms] of Object.entries(WINDOW_MS)) {
    const limit = Number(limits?.[window] || 0);
    if (!limit) continue;
    const used = requests.filter((r) => match(r) && now - Date.parse(r.ts || 0) < ms).length;
    out[window] = { used, limit, remaining: Math.max(0, limit - used), resetAt: nextResetAt(scope, key, requests, now, ms) };
  }
  return out;
}

function nextResetAt(scope, key, requests, now, ms) {
  const match = (r) => scope === 'provider' ? r.provider === key : r.model === key;
  const oldest = requests
    .filter((r) => match(r) && now - Date.parse(r.ts || 0) < ms)
    .map((r) => Date.parse(r.ts || 0))
    .sort((a, b) => a - b)[0];
  return oldest ? new Date(oldest + ms).toISOString() : null;
}

function blockedWindows(scope, usage) {
  return Object.entries(usage || {}).filter(([, v]) => v.used >= v.limit).map(([window, v]) => ({ scope, window, used: v.used, limit: v.limit, resetAt: v.resetAt }));
}

function cooldownActive(state, key) {
  const c = state.cooldowns?.[key];
  if (!c) return false;
  return Date.parse(c.until) > Date.now();
}

function cleanupRateState(state, cfg) {
  const now = Date.now();
  state.version = 3;
  state.leases = (state.leases || []).filter((l) => Date.parse(l.expiresAt || 0) > now);
  state.cooldowns = Object.fromEntries(Object.entries(state.cooldowns || {}).filter(([, v]) => Date.parse(v.until || 0) > now));
  const keepMs = maxConfiguredWindowMs(cfg);
  state.requests = (state.requests || []).filter((r) => Date.parse(r.ts || 0) > now - keepMs);
  return state;
}

function maxConfiguredWindowMs(cfg) {
  const all = [...Object.values(cfg.rateLimits.providers || {}), ...Object.values(cfg.rateLimits.models || {})];
  let max = 0;
  for (const limits of all) for (const [window, ms] of Object.entries(WINDOW_MS)) if (limits?.[window]) max = Math.max(max, ms);
  return max || WINDOW_MS.day;
}


function stripCandidate(c) {
  return {
    model: c.model,
    provider: c.provider,
    available: c.available,
    reason: c.reason,
    registryBlock: c.registryBlock || null,
    recency: c.recency || null,
    reasoningEffort: c.reasoningEffort || null,
    providerLeases: c.providerLeases,
    modelLeases: c.modelLeases,
    providerCooldown: Boolean(c.providerCooldown),
    modelCooldown: Boolean(c.modelCooldown),
    quota: c.quota
  };
}

function selectReasoningEffort(model, metadata = {}, cfg = {}, request = {}, tier = null) {
  const policy = cfg.reasoningEffort || {};
  if (policy.enabled === false) return { supported: false, effort: null, reason: 'reasoning effort disabled by Baton config' };
  const support = reasoningEffortSupport(model, metadata, policy);
  if (!support.supported) {
    if (policy.unsupportedBehavior === 'include_advisory') return { supported: false, effort: null, reason: support.reason, support };
    return null;
  }
  let effort = request.reasoningEffort || request.reasoning || null;
  let source = effort ? 'request' : null;
  if (!effort || effort === 'auto') {
    const role = String(request.role || 'worker');
    if (request.highRisk || String(request.risk || '').toLowerCase() === 'high') {
      effort = policy.highRiskDefault || 'max'; source = 'highRiskDefault';
    } else if (policy.byRole?.[role]) {
      effort = policy.byRole[role]; source = `role:${role}`;
    } else if (/(^|_)(designer|design)(_|$)|design[-_]?lead|art[-_]?director|product[-_]?design/.test(role)) {
      effort = 'max'; source = 'role:design_family';
    } else if (tier && policy.byTier?.[tier]) {
      effort = policy.byTier[tier]; source = `tier:${tier}`;
    } else {
      effort = policy.default || 'medium'; source = 'default';
    }
  }
  effort = clampEffort(effort, support.maxEffort || 'max');
  if (effort === 'none') return { supported: support.supported, effort: null, reason: 'reasoning effort explicitly set to none', support };
  return {
    supported: true,
    effort,
    source,
    support,
    parameter: support.parameter || 'reasoningEffort',
    hints: providerEffortHints(model, effort, support)
  };
}

function reasoningEffortSupport(model, metadata = {}, policy = {}) {
  const provider = String(model || '').split('/')[0];
  const alias = policy.providerAliases?.[provider];
  if (alias?.supported) return { supported: true, reason: `provider alias ${provider}`, maxEffort: alias.maxEffort || 'high', parameter: alias.parameter };
  if (metadata.supportsReasoningEffort === false || metadata.reasoningEffort === false || metadata.controllableReasoning === false) return { supported: false, reason: 'metadata explicitly disables controllable reasoning effort' };
  if (metadata.supportsReasoningEffort === true || metadata.reasoningEffort === true || metadata.supportsThinkingEffort === true || metadata.controllableReasoning === true) return { supported: true, reason: 'metadata support flag', maxEffort: metadata.maxReasoningEffort || metadata.maxThinkingEffort || 'max' };
  const values = flattenValues(metadata).join(' ').toLowerCase();
  if (/reasoning[-_ ]?effort|thinking[-_ ]?budget|thinking[-_ ]?level|controllable[-_ ]?reason/.test(values)) return { supported: true, reason: 'metadata capability signal', maxEffort: 'max' };
  const s = `${model} ${values}`.toLowerCase();
  if (/^openai\//.test(s) && /(gpt[-_]?5|\bo[34](?:[-_]|\b)|gpt[-_]?oss)/.test(s)) return { supported: true, reason: 'known OpenAI reasoning family', maxEffort: 'high', parameter: 'reasoning.effort' };
  if (/^anthropic\//.test(s) && /(claude|sonnet|opus|haiku).*(3\.7|4|4\.|thinking)/.test(s)) return { supported: true, reason: 'known Anthropic extended-thinking family', maxEffort: 'max', parameter: 'thinking' };
  if (/(gemini[-_ ]?2\.5|qwen3|qwen[-_]?3|glm[-_]?5|kimi[-_]?k2|nemotron[-_]?3|nex[-_/]?agi|deepseek[-_/]?r1|deepseek[-_/]?v3|hermes[-_]?3)/.test(s)) return { supported: true, reason: 'known reasoning-capable model family', maxEffort: 'max', parameter: 'reasoningEffort' };
  return { supported: false, reason: 'no reasoning-effort support signal' };
}

function providerEffortHints(model, effort, support = {}) {
  const provider = String(model || '').split('/')[0];
  const openaiEffort = effort === 'max' ? 'high' : effort;
  return {
    generic: { reasoningEffort: effort, thinkingLevel: effort },
    openai: provider === 'openai' ? { reasoning: { effort: openaiEffort }, note: effort === 'max' ? 'OpenAI effort values top out at high; Baton maps max to high.' : undefined } : undefined,
    anthropic: provider === 'anthropic' ? { thinking: { type: 'enabled', effort } } : undefined,
    parameter: support.parameter || 'reasoningEffort'
  };
}

function flattenValues(value, out = []) {
  if (value == null) return out;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out.push(String(value));
  else if (Array.isArray(value)) for (const item of value) flattenValues(item, out);
  else if (typeof value === 'object') for (const [key, val] of Object.entries(value)) { out.push(String(key)); flattenValues(val, out); }
  return out;
}

function clampEffort(effort, maxEffort) {
  const order = ['none','minimal','low','medium','high','max'];
  const e = order.includes(String(effort)) ? String(effort) : 'medium';
  const max = order.includes(String(maxEffort)) ? String(maxEffort) : 'max';
  return order[Math.min(order.indexOf(e), order.indexOf(max))];
}

function buildSpawnHints(model, reasoningEffort) {
  const hints = { model };
  if (reasoningEffort?.supported && reasoningEffort.effort) {
    hints.reasoningEffort = reasoningEffort.effort;
    hints.reasoning = reasoningEffort.hints;
  }
  return hints;
}
