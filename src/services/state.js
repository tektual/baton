import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

export const BATON_VERSION = '2.12.3';

export function baseConfig(api) {
  const cfg = firstObject(
    api?.pluginConfig,
    api?.config?.plugins?.entries?.baton?.config,
    api?.config?.plugins?.baton?.config,
    api?.config?.baton
  ) || {};
  return normalizeConfig(cfg);
}

function firstObject(...values) {
  return values.find((v) => v && typeof v === 'object' && !Array.isArray(v));
}

export function getConfig(api) {
  // Synchronous startup-safe config. Runtime tools should use getRuntimeConfig().
  return baseConfig(api);
}

export async function getRuntimeConfig(api) {
  const base = baseConfig(api);
  const saved = await readJson(paths(api).config, null).catch(() => null);
  return normalizeConfig({ ...base, ...(saved || {}) });
}

function normalizeConfig(cfg = {}) {
  return {
    enabled: cfg.enabled !== false,
    defaultMode: validMode(cfg.defaultMode) ? cfg.defaultMode : 'standard',
    alwaysSpawn: cfg.alwaysSpawn !== false,
    plannerRequired: cfg.plannerRequired !== false,
    plannerTier: validTier(cfg.plannerTier) ? cfg.plannerTier : 'strong_reasoning',
    maxConcurrentPerProvider: clampInt(cfg.maxConcurrentPerProvider, 3, 1, 100),
    maxConcurrentPerModel: clampInt(cfg.maxConcurrentPerModel, 1, 1, 100),
    leaseTtlMs: clampInt(cfg.leaseTtlMs, 900000, 10000, 3600000),
    lockStaleMs: clampInt(cfg.lockStaleMs, 30000, 1000, 600000),
    cooldownMsAfter429: clampInt(cfg.cooldownMsAfter429, 180000, 0, 86400000),
    cooldownMsAfterTimeout: clampInt(cfg.cooldownMsAfterTimeout, 90000, 0, 86400000),
    stateDir: typeof cfg.stateDir === 'string' ? cfg.stateDir : undefined,
    openclawConfigPath: typeof cfg.openclawConfigPath === 'string' ? cfg.openclawConfigPath : undefined,
    enableHooks: cfg.enableHooks === true,
    auditLedger: cfg.auditLedger !== false,
    allowCustomConfigPath: cfg.allowCustomConfigPath === true,
    allowUndiscoveredModels: cfg.allowUndiscoveredModels === true,
    allowStaleModelRouting: cfg.allowStaleModelRouting === true,
    autoResyncBeforeRoute: cfg.autoResyncBeforeRoute !== false,
    validateRegistryOnRoute: cfg.validateRegistryOnRoute !== false,
    routeResyncLive: cfg.routeResyncLive === true,
    prioritizeRecentModels: cfg.prioritizeRecentModels !== false,
    modelRecencyPreferredFraction: clampFloat(cfg.modelRecencyPreferredFraction, 0.3, 0.05, 0.8),
    autoAssignCapabilityTiers: cfg.autoAssignCapabilityTiers !== false,
    autoAllowCapabilityTierModels: cfg.autoAllowCapabilityTierModels === true,
    metadataLongContextThreshold: clampInt(cfg.metadataLongContextThreshold, 1000000, 16000, 5000000),
    registryMaxAgeMs: clampInt(cfg.registryMaxAgeMs, 300000, 10000, 86400000),
    autoPruneMissingModels: cfg.autoPruneMissingModels !== false,
    rateLimits: normalizeRateLimits(cfg.rateLimits),
    reasoningEffort: normalizeReasoningEffortConfig(cfg.reasoningEffort)
  };
}


export function normalizeReasoningEffortConfig(input = {}) {
  const defaults = {
    enabled: true,
    default: 'medium',
    highRiskDefault: 'max',
    unsupportedBehavior: 'omit',
    byTier: {
      fast: 'low',
      balanced: 'medium',
      code: 'max',
      long_context: 'high',
      strong_reasoning: 'high',
      creative: 'high',
      multimodal: 'medium'
    },
    byRole: {
      planner_orchestrator: 'high',
      validator: 'high',
      security_reviewer: 'max',
      compliance_reviewer: 'high',
      brand_safety_reviewer: 'high',
      analyst: 'high',
      data_analyst: 'high',
      bi_analyst: 'high',
      coder: 'max',
      automation_agent: 'high',
      integration_agent: 'high',
      researcher: 'medium',
      writer: 'medium',
      social_media_manager: 'medium',
      designer: 'max',
      ux_designer: 'max',
      ui_designer: 'max',
      product_designer: 'max',
      art_director: 'max',
      creative_director: 'max',
      customer_support_agent: 'low'
    },
    providerAliases: {}
  };
  const cfg = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  return {
    enabled: cfg.enabled !== false,
    default: validEffort(cfg.default) ? cfg.default : defaults.default,
    highRiskDefault: validEffort(cfg.highRiskDefault) ? cfg.highRiskDefault : defaults.highRiskDefault,
    unsupportedBehavior: ['omit','include_advisory'].includes(String(cfg.unsupportedBehavior)) ? String(cfg.unsupportedBehavior) : defaults.unsupportedBehavior,
    byTier: { ...defaults.byTier, ...filterEffortMap(cfg.byTier) },
    byRole: { ...defaults.byRole, ...filterEffortMap(cfg.byRole) },
    providerAliases: normalizeProviderAliases(cfg.providerAliases)
  };
}

function filterEffortMap(map = {}) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  return Object.fromEntries(Object.entries(map).filter(([, v]) => validEffort(v)).map(([k, v]) => [String(k), String(v)]));
}

function normalizeProviderAliases(map = {}) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return {};
  const out = {};
  for (const [provider, value] of Object.entries(map)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
    out[String(provider)] = {
      supported: value.supported === true,
      maxEffort: validEffort(value.maxEffort) ? value.maxEffort : 'high',
      parameter: typeof value.parameter === 'string' ? value.parameter : undefined
    };
  }
  return out;
}

export function validEffort(v) { return ['none','minimal','low','medium','high','max','auto'].includes(String(v)); }

export function normalizeRateLimits(input = {}) {
  const normalizeGroup = (group = {}) => Object.fromEntries(
    Object.entries(group || {}).map(([key, value]) => [String(key), normalizeWindowLimit(value)]).filter(([, value]) => value.minute || value.hour || value.day)
  );
  return {
    providers: normalizeGroup(input.providers),
    models: normalizeGroup(input.models)
  };
}

export function normalizeWindowLimit(value = {}) {
  const out = {
    minute: clampInt(value.minute, 0, 0, 1_000_000),
    hour: clampInt(value.hour, 0, 0, 10_000_000),
    day: clampInt(value.day, 0, 0, 100_000_000)
  };
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v > 0));
}

function clampInt(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function clampFloat(value, fallback, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function validMode(v) { return ['quick','standard','careful','cheap','high-confidence','creative','private','rate-safe'].includes(String(v)); }
function validTier(v) { return ['fast','balanced','code','long_context','strong_reasoning','creative','multimodal'].includes(String(v)); }

export function resolveBatonStateDir(api) {
  const cfg = baseConfig(api);
  if (cfg.stateDir) return path.resolve(cfg.stateDir);
  const runtimeStateDir = api?.runtime?.stateDir || api?.runtime?.state?.dir || api?.stateDir;
  if (runtimeStateDir) return path.join(String(runtimeStateDir), 'baton');
  return path.join(os.homedir(), '.openclaw', 'baton');
}

export async function ensureDir(dir) { await fs.mkdir(dir, { recursive: true }); }

export async function readJson(file, fallback = null) {
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (err) { if (err?.code === 'ENOENT') return fallback; throw err; }
}

export async function writeJson(file, value) {
  await ensureDir(path.dirname(file));
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await fs.writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await fs.rename(tmp, file);
}

export async function appendJsonl(file, value) {
  await ensureDir(path.dirname(file));
  await fs.appendFile(file, JSON.stringify(value) + '\n', 'utf8');
}

export async function withStateLock(api, name, fn) {
  const dir = resolveBatonStateDir(api);
  await ensureDir(dir);
  const lockFile = path.join(dir, `${name}.lock`);
  const cfg = baseConfig(api);
  const deadline = Date.now() + 5000;
  while (true) {
    try {
      const handle = await fs.open(lockFile, 'wx');
      try { return await fn(); }
      finally { await handle.close().catch(() => {}); await fs.unlink(lockFile).catch(() => {}); }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      await removeStaleLock(lockFile, cfg.lockStaleMs);
      if (Date.now() > deadline) throw new Error(`Timed out waiting for Baton state lock: ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 50 + Math.floor(Math.random() * 100)));
    }
  }
}

async function removeStaleLock(file, staleMs) {
  try {
    const stat = await fs.stat(file);
    if (Date.now() - stat.mtimeMs > staleMs) await fs.unlink(file).catch(() => {});
  } catch {}
}

export function paths(api, agentId = 'global') {
  const root = resolveBatonStateDir(api);
  const agentRoot = path.join(root, 'agents', sanitizeId(agentId));
  return {
    root,
    agentRoot,
    config: path.join(root, 'baton.config.json'),
    registry: path.join(root, 'model-registry.json'),
    allowlist: path.join(root, 'model-allowlist.json'),
    agentAllowlist: path.join(agentRoot, 'model-allowlist.json'),
    rateState: path.join(root, 'runtime', 'rate-state.json'),
    runs: path.join(root, 'runs'),
    ledger: path.join(root, 'runtime', 'model-routing-ledger.jsonl')
  };
}

export function sanitizeId(id) {
  return String(id || 'global').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 120) || 'global';
}

export function nowIso() { return new Date().toISOString(); }

export function newId(prefix = 'baton') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}
