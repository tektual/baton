import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { parseJsonish } from './jsonish.js';
import fsSync from 'node:fs';
import path from 'node:path';
import { getConfig, getRuntimeConfig, paths, readJson, writeJson, nowIso } from './state.js';

const execFileAsync = promisify(execFile);
const TIERS = ['fast', 'balanced', 'code', 'long_context', 'strong_reasoning', 'creative', 'multimodal'];

export function normalizeModelRef(ref, providerHint) {
  if (!ref || typeof ref !== 'string') return null;
  const trimmed = ref.trim();
  if (!trimmed) return null;

  // In a provider model list, strings are model ids, not full refs.
  // Model ids can themselves contain / and :, for example
  // hf.co/Org/Model:Q4_K_M, so always prefix with the provider hint
  // unless the value is already provider/model for that same provider.
  if (providerHint) {
    const provider = String(providerHint).trim();
    if (!provider) return null;
    return trimmed.startsWith(`${provider}/`) ? trimmed : `${provider}/${trimmed}`;
  }

  return trimmed.includes('/') ? trimmed : null;
}

export function emptyAllowlist() {
  return {
    version: 2,
    updatedAt: nowIso(),
    models: [],
    blockedModels: [],
    blockedProviders: [],
    tiers: Object.fromEntries(TIERS.map((tier) => [tier, { models: [], fallback: fallbackForTier(tier), maxAttempts: 2 }])),
    roles: defaultRoleTiers()
  };
}

export function defaultRoleTiers() {
  return {
    planner_orchestrator: { preferredTier: 'strong_reasoning' },
    researcher: { preferredTier: 'balanced' },
    analyst: { preferredTier: 'strong_reasoning' },
    coder: { preferredTier: 'code' },
    validator: { preferredTier: 'strong_reasoning', preferDifferentProviderFrom: 'implementer' },
    security_reviewer: { preferredTier: 'strong_reasoning' },
    writer: { preferredTier: 'creative' },
    editor: { preferredTier: 'balanced' },
    social_media_manager: { preferredTier: 'creative' },
    social_media_lead: { preferredTier: 'creative' },
    community_manager: { preferredTier: 'creative' },
    growth_marketer: { preferredTier: 'creative' },
    paid_ads_specialist: { preferredTier: 'creative' },
    lifecycle_marketer: { preferredTier: 'creative' },
    pr_comms_specialist: { preferredTier: 'creative' },
    customer_support_agent: { preferredTier: 'balanced' },
    account_manager: { preferredTier: 'balanced' },
    sales_ops: { preferredTier: 'balanced' },
    product_manager: { preferredTier: 'strong_reasoning' },
    ux_researcher: { preferredTier: 'balanced' },
    data_analyst: { preferredTier: 'strong_reasoning' },
    bi_analyst: { preferredTier: 'strong_reasoning' },
    tutor: { preferredTier: 'balanced' },
    instructional_designer: { preferredTier: 'creative' },
    video_producer: { preferredTier: 'creative' },
    podcast_producer: { preferredTier: 'creative' },
    ai_agent: { preferredTier: 'balanced' },
    browser_agent: { preferredTier: 'balanced' },
    tool_operator: { preferredTier: 'balanced' },
    automation_agent: { preferredTier: 'code' },
    integration_agent: { preferredTier: 'code' },
    brand_safety_reviewer: { preferredTier: 'strong_reasoning' },
    compliance_reviewer: { preferredTier: 'strong_reasoning' },
    synthesiser: { preferredTier: 'strong_reasoning' },
    worker: { preferredTier: 'balanced' }
  };
}

export function fallbackForTier(tier) {
  const map = {
    fast: 'balanced',
    balanced: 'strong_reasoning',
    code: 'strong_reasoning',
    long_context: 'strong_reasoning',
    creative: 'balanced',
    multimodal: 'strong_reasoning',
    strong_reasoning: null
  };
  return map[tier] ?? 'balanced';
}

export async function scanModels(api, opts = {}) {
  const cfg = getConfig(api);
  if (opts.configPath && !cfg.allowCustomConfigPath) {
    throw new Error('baton_scan_models configPath is disabled by default. Set plugins.entries.baton.config.allowCustomConfigPath=true, or configure openclawConfigPath.');
  }
  const found = new Map();
  const sources = [];

  for (const source of await configSources(api, cfg, opts)) {
    try {
      if (source.type === 'file') {
        const text = await fs.readFile(source.path, 'utf8');
        collectFromConfig(parseJsonish(text), found);
        sources.push(`config:${source.path}`);
      } else if (source.type === 'object') {
        collectFromConfig(source.value, found);
        sources.push(source.name || 'api.config');
      }
    } catch (err) {
      sources.push(`${source.type === 'file' ? `config:${source.path}` : source.name || 'api.config'}:error:${err.message}`);
    }
  }

  if (opts.live !== false) {
    const live = await scanLiveModels();
    for (const model of live) addModel(found, model.ref, { ...model, source: 'openclaw models list' });
    sources.push(`openclaw models list:${live.length}`);
  }

  const models = applyRecencyPrioritization([...found.values()], cfg).sort((a, b) => a.ref.localeCompare(b.ref));
  const diagnostics = scanDiagnostics(models, sources, cfg);
  const registry = {
    version: 2,
    scannedAt: nowIso(),
    source: sources.length ? sources.join(', ') : 'none',
    diagnostics,
    providerBreakdown: diagnostics.providers,
    models
  };
  if (opts.write !== false) {
    await writeJson(paths(api).registry, registry);
    if (opts.reconcile !== false) await reconcileAllowlists(api, registry, opts);
  }
  return registry;
}

async function configSources(api, cfg, opts) {
  const out = [];
  const seenFiles = new Set();
  const addFile = async (file) => {
    if (!file || typeof file !== 'string') return;
    const resolved = path.resolve(file);
    if (seenFiles.has(resolved)) return;
    try {
      const stat = await fs.stat(resolved);
      if (stat.isFile()) { out.push({ type: 'file', path: resolved }); seenFiles.add(resolved); }
    } catch {}
  };

  if (opts.configPath) await addFile(opts.configPath);
  else {
    await addFile(cfg.openclawConfigPath);
    await addFile(process.env.OPENCLAW_CONFIG_PATH);
    // Some OpenClaw plugin API surfaces provide a resolved config path under runtime/config metadata.
    await addFile(api?.runtime?.configPath || api?.configPath || api?.config?.configPath);
    // Prefer the real on-disk user config when present; api.config can be a narrowed runtime view.
    await addFile(path.join(process.env.HOME || process.cwd(), '.openclaw', 'openclaw.json'));
    await addFile(path.join(process.cwd(), 'openclaw.json'));
  }

  if (api?.config && typeof api.config === 'object') out.push({ type: 'object', name: 'api.config', value: api.config });
  return out;
}

function scanDiagnostics(models, sources = [], cfg = {}) {
  const providers = {};
  for (const model of models) {
    const provider = model.provider || String(model.ref || '').split('/')[0];
    if (!provider) continue;
    providers[provider] = (providers[provider] || 0) + 1;
  }
  const metadataCoverage = modelMetadataCoverage(models, cfg);
  return {
    total: models.length,
    providers,
    providerCount: Object.keys(providers).length,
    metadataCoverage,
    sources
  };
}

export function modelMetadataCoverage(models = [], cfg = {}) {
  const threshold = Number(cfg.metadataLongContextThreshold || 1000000);
  const total = models.length;
  const coverage = {
    total,
    releaseDate: 0,
    contextWindow: 0,
    longContextEligible: 0,
    visionOrMultimodal: 0,
    capabilitiesArray: 0,
    legacyOrDeprecated: 0,
    missingReleaseDate: 0,
    missingContextWindow: 0,
    missingVisionSignal: 0,
    examplesMissingReleaseDate: [],
    examplesMissingContextWindow: []
  };
  for (const model of models) {
    const md = model.metadata || {};
    const hasDate = hasReleaseDateSignal(md);
    const context = extractContextWindow(md, model.ref || '');
    const hasVision = hasVisionSignal(md, model.ref || '');
    if (hasDate) coverage.releaseDate++;
    else if (coverage.examplesMissingReleaseDate.length < 10) coverage.examplesMissingReleaseDate.push(model.ref);
    if (context > 0) coverage.contextWindow++;
    else if (coverage.examplesMissingContextWindow.length < 10) coverage.examplesMissingContextWindow.push(model.ref);
    if (context >= threshold) coverage.longContextEligible++;
    if (hasVision) coverage.visionOrMultimodal++;
    if (Array.isArray(md.capabilities) || Array.isArray(md.capability) || Array.isArray(md.modalities)) coverage.capabilitiesArray++;
    if (isOldModel(model.ref, md)) coverage.legacyOrDeprecated++;
  }
  coverage.missingReleaseDate = total - coverage.releaseDate;
  coverage.missingContextWindow = total - coverage.contextWindow;
  coverage.missingVisionSignal = total - coverage.visionOrMultimodal;
  coverage.summary = [
    `${coverage.releaseDate}/${total} have releaseDate/releasedAt/createdAt/updatedAt/date`,
    `${coverage.contextWindow}/${total} have contextWindow/contextTokens/maxContext metadata`,
    `${coverage.longContextEligible}/${total} meet long_context threshold (${threshold})`,
    `${coverage.visionOrMultimodal}/${total} have vision/multimodal signals`
  ];
  return coverage;
}

function hasReleaseDateSignal(metadata = {}) {
  return Boolean(metadata.releaseDate || metadata.releasedAt || metadata.createdAt || metadata.updatedAt || metadata.date);
}

export async function scanLiveModels() {
  try {
    const { stdout } = await execFileAsync('openclaw', ['models', 'list', '--json'], { timeout: 8000, maxBuffer: 5_000_000 });
    const parsed = JSON.parse(stdout);
    const rows = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.models) ? parsed.models : [];
    return rows.map((m) => {
      const ref = normalizeModelRef(m.ref || m.id || m.model || m.name, m.provider);
      return ref ? { ref, provider: ref.split('/')[0], live: true, metadata: m } : null;
    }).filter(Boolean);
  } catch {
    return [];
  }
}

export function collectFromConfig(config, found = new Map()) {
  const add = (ref, provider, meta = {}) => addModel(found, normalizeModelRef(ref, provider), meta);

  const def = config?.agents?.defaults || {};
  scanModelField(def.model, (ref) => add(ref, null, { source: 'agents.defaults.model' }));
  scanModelField(def.subagents?.model, (ref) => add(ref, null, { source: 'agents.defaults.subagents.model' }));
  scanModelsField(def.models, (ref) => add(ref, null, { source: 'agents.defaults.models' }));

  for (const agent of asArray(config?.agents?.list)) {
    scanModelField(agent?.model, (ref) => add(ref, null, { source: `agents.list.${agent?.id || agent?.name || 'agent'}.model` }));
    scanModelsField(agent?.models, (ref) => add(ref, null, { source: `agents.list.${agent?.id || agent?.name || 'agent'}.models` }));
    scanModelField(agent?.subagents?.model, (ref) => add(ref, null, { source: `agents.list.${agent?.id || agent?.name || 'agent'}.subagents.model` }));
  }

  collectProviderModels(config?.models?.providers, add);
  return found;
}

export function collectProviderModels(providers, add) {
  if (!providers) return;

  if (Array.isArray(providers)) {
    for (const providerCfg of providers) {
      const provider = inferProviderName(providerCfg);
      if (!provider) continue;
      scanProviderModelList(providerCfg?.models ?? providerCfg?.modelList ?? providerCfg?.availableModels, provider, add, 'models.providers[]');
      // Some provider configs put aliases/catalogs in nested fields. Scan them as provider-local model lists too.
      scanProviderModelList(providerCfg?.catalog, provider, add, 'models.providers[].catalog');
      scanProviderModelList(providerCfg?.aliases, provider, add, 'models.providers[].aliases');
    }
    return;
  }

  if (typeof providers === 'object') {
    for (const [providerKey, providerCfg] of Object.entries(providers)) {
      const provider = inferProviderName(providerCfg, providerKey);
      if (!provider) continue;

      // Main OpenClaw shape: models.providers.<provider>.models
      scanProviderModelList(providerCfg?.models, provider, add, `models.providers.${provider}.models`);

      // Also support shorthand shapes:
      // models.providers.<provider> = ["model-a", {id:"model-b"}]
      // models.providers.<provider> = { "model-a": {...}, "model-b": true }
      if (Array.isArray(providerCfg) || typeof providerCfg === 'string') {
        scanProviderModelList(providerCfg, provider, add, `models.providers.${provider}`);
      } else if (providerCfg && typeof providerCfg === 'object' && !('models' in providerCfg)) {
        const ignoredProviderFields = new Set(['id','name','provider','type','baseURL','baseUrl','apiKey','apiKeyEnv','env','enabled','disabled','timeout','headers','options','config','models','modelList','availableModels','catalog','aliases']);
        const modelish = {};
        for (const [key, val] of Object.entries(providerCfg)) if (!ignoredProviderFields.has(key)) modelish[key] = val;
        scanProviderModelList(modelish, provider, add, `models.providers.${provider}`);
      }

      scanProviderModelList(providerCfg?.catalog, provider, add, `models.providers.${provider}.catalog`);
      scanProviderModelList(providerCfg?.aliases, provider, add, `models.providers.${provider}.aliases`);
      scanProviderModelList(providerCfg?.availableModels, provider, add, `models.providers.${provider}.availableModels`);
    }
  }
}

function inferProviderName(providerCfg, fallback) {
  if (typeof providerCfg === 'string') return fallback || null;
  if (providerCfg && typeof providerCfg === 'object') {
    return providerCfg.id || providerCfg.name || providerCfg.provider || providerCfg.providerId || fallback || null;
  }
  return fallback || null;
}

function scanProviderModelList(value, provider, add, source = 'models.providers.models') {
  if (!value) return;

  const emit = (modelId, meta = {}) => {
    if (!modelId || typeof modelId !== 'string') return;
    add(modelId, provider, { providerConfig: true, source, metadata: meta });
  };

  if (typeof value === 'string') {
    emit(value);
    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') emit(item);
      else if (item && typeof item === 'object') {
        const id = item.ref || item.id || item.model || item.name || item.value || item.key;
        if (id) emit(id, item);
        // Some configs use nested variants under one model object.
        scanProviderModelList(item.models || item.variants || item.children, provider, add, source);
      }
    }
    return;
  }

  if (typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      if (val === false || val == null) continue;
      if (typeof val === 'string') {
        // If the value is a model id, use it; otherwise the map key is the id.
        emit(val || key);
      } else if (val && typeof val === 'object') {
        emit(val.ref || val.id || val.model || val.name || key, val);
        scanProviderModelList(val.models || val.variants || val.children, provider, add, source);
      } else {
        emit(key);
      }
    }
  }
}

function scanModelField(value, add) {
  if (!value) return;
  if (typeof value === 'string') add(value);
  else if (typeof value === 'object') {
    if (value.primary) add(value.primary);
    if (value.ref || value.id || value.model || value.name) add(value.ref || value.id || value.model || value.name);
    if (Array.isArray(value.fallbacks)) for (const f of value.fallbacks) scanModelField(f, add);
  }
}

function scanModelsField(value, add) {
  if (!value) return;
  if (typeof value === 'string') { add(value); return; }
  if (Array.isArray(value)) { for (const item of value) scanModelField(item, add); return; }
  if (typeof value === 'object') {
    for (const [key, val] of Object.entries(value)) {
      if (val === false || val == null) continue;
      if (typeof val === 'string') add(val.includes('/') ? val : key.includes('/') ? key : val);
      else if (val && typeof val === 'object') scanModelField({ ...val, ref: val.ref || val.id || val.model || key }, add);
      else add(key);
    }
  }
}

function addModel(found, ref, meta = {}) {
  if (!ref || !ref.includes('/')) return;
  const existing = found.get(ref) || { ref, provider: ref.split('/')[0], discoveredAt: nowIso(), sources: [], metadata: {} };
  existing.sources.push(meta.source || (meta.providerConfig ? 'openclaw.json provider' : 'openclaw config'));
  existing.live = existing.live || meta.live || false;
  existing.metadata = enrichReleaseMetadata(ref, { ...existing.metadata, ...(meta.metadata || {}) });
  existing.suggestedTiers = suggestTiers(ref, existing.metadata);
  found.set(ref, existing);
}

export function suggestTiers(ref, metadata = {}) {
  const s = `${ref} ${JSON.stringify(metadata)}`.toLowerCase();
  const tiers = new Set();
  const context = extractContextWindow(metadata, s);
  const old = isOldModel(ref, metadata);
  const tiny = isTinyModel(ref, metadata);

  if (tiny && !old) tiers.add('fast');

  if (!old && /code|coder|qwen.*coder|deepseek[-_/]coder|devstral|codestral|gpt-.*code|code[-_]?/.test(s)) {
    tiers.add('code');
  }

  // Strong reasoning is intentionally curated. Do not include broad tokens like bare "r1".
  if (!old && /(opus|\bo3\b|\bo4\b|reasoning|thinking|sonnet|gpt-5|gpt-oss|nemotron.*ultra|glm-5|qwen3\.7|qwen[-_]?3\.7|kimi-k2\.[67]|nex[-_/]?agi|hermes-3|large)/.test(s)) {
    tiers.add('strong_reasoning');
  }

  if (!old && /creative|writer|gpt|claude|sonnet|opus|kimi|qwen|glm|nex|hermes/.test(s)) tiers.add('creative');
  if (!old && hasVisionSignal(metadata, s)) tiers.add('multimodal');
  if (!old && (context >= 1000000 || /long|1m|million[-_ ]?context/.test(s))) tiers.add('long_context');

  // Balanced is a curated general-purpose tier, not a catch-all.
  if (!old && !tiny && isBalancedGeneralModel(ref, metadata, s, context)) tiers.add('balanced');

  return [...tiers];
}

export function applyRecencyPrioritization(models, cfg = {}) {
  const enabled = cfg.prioritizeRecentModels !== false;
  const fraction = Math.min(0.8, Math.max(0.05, Number(cfg.modelRecencyPreferredFraction || 0.3)));
  const enriched = models.map((model) => {
    const score = estimateModelRecency(model.ref, model.metadata || {});
    const legacy = isOldModel(model.ref, model.metadata || {});
    return { ...model, metadata: { ...(model.metadata || {}), batonRecency: { score, legacy } } };
  });
  if (!enabled || !enriched.length) return enriched;

  const current = enriched.filter((m) => !m.metadata.batonRecency.legacy);
  const sorted = [...current].sort((a, b) => b.metadata.batonRecency.score - a.metadata.batonRecency.score || a.ref.localeCompare(b.ref));
  const preferredCount = Math.max(1, Math.ceil(sorted.length * fraction));
  const preferred = new Set(sorted.slice(0, preferredCount).map((m) => m.ref));

  return enriched.map((model) => {
    const recency = model.metadata.batonRecency;
    const rank = sorted.findIndex((m) => m.ref === model.ref);
    const bucket = recency.legacy ? 'legacy' : preferred.has(model.ref) ? 'preferred' : 'fallback';
    const out = {
      ...model,
      metadata: {
        ...model.metadata,
        batonRecency: {
          ...recency,
          rank: rank >= 0 ? rank + 1 : null,
          preferredFraction: fraction,
          bucket
        }
      }
    };
    // Suggested tiers are used for automatic tier assignment. Keep older/current-low-rank
    // models available in the allowlist, but do not auto-promote them into primary
    // general/reasoning tiers; they remain fallbacks unless explicitly assigned.
    if (bucket !== 'preferred') {
      out.suggestedTiers = (out.suggestedTiers || []).filter((tier) => !['balanced', 'strong_reasoning'].includes(tier));
    }
    return out;
  });
}

export function extractContextWindow(metadata = {}, searchable = '') {
  const directKeys = ['contextWindow', 'contextTokens', 'maxContextTokens', 'maxContext', 'context_length', 'contextLength', 'maxInputTokens', 'inputTokenLimit'];
  for (const key of directKeys) {
    const val = metadata?.[key];
    const parsed = parseTokenCount(val);
    if (parsed) return parsed;
  }
  const caps = flattenMetadataValues(metadata).join(' ').toLowerCase();
  return parseLargestContext(`${searchable} ${caps}`);
}

function parseTokenCount(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value !== 'string') return 0;
  const s = value.trim().toLowerCase();
  const m = s.match(/(\d+(?:\.\d+)?)\s*(m|million|k|b)?/);
  if (!m) return 0;
  const n = Number(m[1]);
  const unit = m[2] || '';
  if (unit === 'm' || unit === 'million') return n * 1_000_000;
  if (unit === 'k') return n * 1_000;
  if (unit === 'b') return n * 1_000_000_000;
  return n;
}

function parseLargestContext(text) {
  let best = 0;
  for (const match of String(text || '').toLowerCase().matchAll(/(\d+(?:\.\d+)?)\s*(m|million|k)\b/g)) {
    best = Math.max(best, parseTokenCount(`${match[1]}${match[2]}`));
  }
  return best;
}

function hasVisionSignal(metadata = {}, searchable = '') {
  if (metadata.supportsVision === true || metadata.vision === true || metadata.multimodal === true) return true;
  const values = flattenMetadataValues(metadata).join(' ').toLowerCase();
  return /\b(vision|visual|image|images|multimodal|multi-modal|vlm|\bvl\b|omni)\b/.test(`${searchable} ${values}`);
}

function flattenMetadataValues(value, out = []) {
  if (value == null) return out;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') out.push(String(value));
  else if (Array.isArray(value)) for (const item of value) flattenMetadataValues(item, out);
  else if (typeof value === 'object') for (const [key, val] of Object.entries(value)) { out.push(String(key)); flattenMetadataValues(val, out); }
  return out;
}


export function enrichReleaseMetadata(ref, metadata = {}) {
  if (hasReleaseDateSignal(metadata)) return metadata;
  const inferred = inferReleaseDate(ref, metadata);
  if (!inferred) return metadata;
  return {
    ...metadata,
    releaseDate: inferred.date,
    releaseDateSource: inferred.source,
    releaseDateConfidence: inferred.confidence,
    releaseDateEstimated: true
  };
}

export function inferReleaseDate(ref, metadata = {}) {
  const s = `${ref} ${flattenMetadataValues(metadata).join(' ')}`.toLowerCase();
  const rules = [
    [/qwen[-_]?3\.7|qwen3\.7/, '2026-07-01', 'family:qwen3.7', 'estimated'],
    [/glm[-_ ]?5\.2|glm5\.2/, '2026-06-01', 'family:glm-5.2', 'estimated'],
    [/kimi[-_]?k2\.7/, '2026-07-01', 'family:kimi-k2.7', 'estimated'],
    [/kimi[-_]?k2\.6/, '2026-06-01', 'family:kimi-k2.6', 'estimated'],
    [/nemotron[-_ ]?3/, '2026-06-01', 'family:nemotron-3', 'estimated'],
    [/nex[-_/]?(?:n2|agi)/, '2026-06-01', 'family:nex-agi', 'estimated'],
    [/gpt[-_]?5(?:\.|-|_|$)|gpt-5/, '2025-08-01', 'family:gpt-5', 'estimated'],
    [/gpt[-_]?oss/, '2025-08-01', 'family:gpt-oss', 'estimated'],
    [/claude.*(?:sonnet|opus).*4|(?:sonnet|opus)[-_ ]?4|claude[-_ ]?4/, '2025-05-01', 'family:claude-4', 'estimated'],
    [/gemini[-_ ]?2\.5/, '2025-03-01', 'family:gemini-2.5', 'estimated'],
    [/deepseek[-_/]?r1(?![-_/]coder)/, '2025-01-01', 'family:deepseek-r1', 'estimated'],
    [/deepseek[-_/]?v3/, '2024-12-01', 'family:deepseek-v3', 'estimated'],
    [/qwen[-_]?3(?!\.7)|qwen3(?!\.7)/, '2025-04-01', 'family:qwen3', 'estimated'],
    [/qwen[-_]?2\.5|qwen2\.5/, '2024-09-01', 'family:qwen2.5', 'estimated'],
    [/llama[-_ ]?4/, '2025-04-01', 'family:llama-4', 'estimated'],
    [/llama[-_ ]?3\.3/, '2024-12-01', 'family:llama-3.3', 'estimated'],
    [/llama[-_ ]?3\.1/, '2024-07-01', 'family:llama-3.1', 'estimated'],
    [/hermes[-_ ]?3/, '2024-08-01', 'family:hermes-3', 'estimated'],
    [/mistral[-_ ]?large/, '2024-02-01', 'family:mistral-large', 'estimated']
  ];
  for (const [rx, date, source, confidence] of rules) {
    if (rx.test(s)) return { date, source: `baton-${source}`, confidence };
  }
  const yearMatches = [...s.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1])).filter((y) => y >= 2020 && y <= 2030);
  if (yearMatches.length) {
    const year = Math.max(...yearMatches);
    return { date: `${year}-07-01`, source: 'baton-name-year', confidence: 'low' };
  }
  return null;
}

export function estimateModelRecency(ref, metadata = {}) {
  const s = `${ref} ${JSON.stringify(metadata)}`.toLowerCase();
  const explicit = parseDateScore(metadata.releaseDate || metadata.releasedAt || metadata.createdAt || metadata.updatedAt || metadata.date || metadata.estimatedReleaseDate || metadata.batonEstimatedReleaseDate);
  if (explicit) return explicit;
  if (isOldModel(ref, metadata)) return 100;

  let score = 500;
  const year = [...s.matchAll(/\b(20\d{2})\b/g)].map((m) => Number(m[1])).sort((a, b) => b - a)[0];
  if (year) score = Math.max(score, Math.min(980, (year - 2020) * 120 + 260));

  const families = [
    [/gpt-5|gpt-oss|o4\b|claude.*4|sonnet-4|opus-4|qwen3\.7|qwen[-_]?3\.7|glm-5\.2|kimi-k2\.[67]|nemotron-3|nex[-_/]?n2|nex[-_/]?agi/, 950],
    [/qwen3|glm-5|kimi-k2|hermes-3|llama[-_ ]?4|gemini[-_ ]?2\.5|mistral[-_ ]?large/, 850],
    [/qwen2\.5|llama[-_ ]?3\.3|llama[-_ ]?3\.1|deepseek[-_/]?v3|codestral|devstral/, 680],
    [/qwen2\b|llama[-_ ]?3\b|mixtral|command[-_ ]?r/, 520]
  ];
  for (const [rx, val] of families) if (rx.test(s)) score = Math.max(score, val);
  if (/:free|:cloud|preview|experimental/.test(s)) score -= 15; // still routeable, just slightly lower priority.
  return Math.max(0, Math.min(1000, score));
}

function parseDateScore(value) {
  const ts = Date.parse(value || '');
  if (!Number.isFinite(ts)) return 0;
  const years = (Date.now() - ts) / (365.25 * 24 * 60 * 60 * 1000);
  return Math.max(0, Math.min(1000, Math.round(1000 - years * 120)));
}

export function isOldModel(ref, metadata = {}) {
  const refText = String(ref || '').toLowerCase();
  const tags = Array.isArray(metadata.tags) ? metadata.tags.map((t) => String(t).toLowerCase()) : [];
  if (metadata.legacy === true || metadata.deprecated === true || metadata.old === true) return true;
  if (tags.some((t) => ['legacy', 'deprecated', 'old'].includes(t))) return true;
  const lifecycleText = [metadata.status, metadata.lifecycle, metadata.deprecationStatus, metadata.description]
    .filter((v) => typeof v === 'string')
    .join(' ')
    .toLowerCase();
  // Do not regex against JSON.stringify(metadata): keys like batonRecency.legacy=false
  // would otherwise falsely mark every enriched model as old.
  return /(legacy|deprecated|obsolete)/.test(lifecycleText)
    || /(deepseek[-_/]?r1(?![-_/]coder)|\br1\b.*legacy|llama[-_ ]?2|mixtral[-_ ]?8x7b)/.test(refText);
}

export function isTinyModel(ref, metadata = {}) {
  const s = `${ref} ${JSON.stringify(metadata)}`.toLowerCase();
  const params = Number(metadata.parameterCount || metadata.parameters || metadata.params || 0);
  if (params && params < 9_000_000_000) return true;
  if (metadata.sizeClass && ['tiny', 'small'].includes(String(metadata.sizeClass).toLowerCase())) return true;
  return /(nano|micro|mini|haiku|flash|lite|small|\b[1-8](?:\.\d)?b\b|[-_:][1-8](?:\.\d)?b(?:[-_:]|$))/.test(s);
}

function isBalancedGeneralModel(ref, metadata, s, context) {
  if (metadata.generalPurpose === true || metadata.balanced === true) return true;
  if (context >= 32000) return true;
  if (/(sonnet|claude|gpt-4|gpt-5|qwen|glm|kimi|nemotron|nex|hermes|llama[-_ ]?3|mistral[-_ ]?(?:large|medium)|command[-_ ]?r|gemini)/.test(s)) return true;
  const size = s.match(/\b(\d{2,3})(?:\.\d)?b\b/);
  return Boolean(size && Number(size[1]) >= 14);
}

export async function loadAllowlist(api, agentId = 'global') {
  const p = paths(api, agentId);
  const global = await readJson(p.allowlist, emptyAllowlist());
  const agent = await readJson(p.agentAllowlist, null);
  return mergeAllowlists(global, agent);
}

export async function saveAllowlist(api, allowlist, agentId = 'global') {
  allowlist.updatedAt = nowIso();
  const p = paths(api, agentId);
  await writeJson(agentId && agentId !== 'global' ? p.agentAllowlist : p.allowlist, normalizeAllowlist(allowlist));
}

export async function saveGlobalAllowlist(api, allowlist) {
  return saveAllowlist(api, allowlist, 'global');
}

export function mergeAllowlists(global, agent) {
  if (!agent) return normalizeAllowlist(global || emptyAllowlist());
  const merged = normalizeAllowlist({ ...global, ...agent });
  merged.models = unique([...(global?.models || []), ...(agent?.models || [])]);
  merged.blockedModels = unique([...(global?.blockedModels || []), ...(agent?.blockedModels || [])]);
  merged.blockedProviders = unique([...(global?.blockedProviders || []), ...(agent?.blockedProviders || [])]);
  merged.tiers = { ...normalizeAllowlist(global).tiers, ...normalizeAllowlist(agent).tiers };
  merged.roles = { ...(global?.roles || {}), ...(agent?.roles || {}) };
  return merged;
}

export function normalizeAllowlist(allowlist) {
  const out = { ...emptyAllowlist(), ...(allowlist || {}) };
  out.models = unique(out.models || []);
  out.blockedModels = unique(out.blockedModels || []);
  out.blockedProviders = unique(out.blockedProviders || []);
  for (const tier of TIERS) {
    const current = out.tiers?.[tier];
    if (Array.isArray(current)) out.tiers[tier] = { models: unique(current), fallback: fallbackForTier(tier), maxAttempts: 2 };
    else out.tiers[tier] = { models: unique(current?.models || []), fallback: current?.fallback ?? fallbackForTier(tier), maxAttempts: Number(current?.maxAttempts || 2) };
  }
  out.roles = { ...defaultRoleTiers(), ...(out.roles || {}) };
  return out;
}



export function registryModelSet(registry) {
  return new Set((registry?.models || []).map((m) => m.ref).filter(Boolean));
}

export function registryProviderSet(registry) {
  const providers = new Set();
  for (const model of registry?.models || []) {
    const provider = model.provider || String(model.ref || '').split('/')[0];
    if (provider) providers.add(provider);
  }
  return providers;
}

export function registryAgeMs(registry) {
  const ts = Date.parse(registry?.scannedAt || 0);
  return Number.isFinite(ts) && ts > 0 ? Date.now() - ts : Infinity;
}

export async function ensureFreshRegistry(api, opts = {}) {
  const cfg = await getRuntimeConfig(api);
  let registry = await readJson(paths(api).registry, null);
  const stale = !registry || registryAgeMs(registry) > cfg.registryMaxAgeMs;
  if (cfg.validateRegistryOnRoute || (cfg.autoResyncBeforeRoute && stale)) {
    registry = await scanModels(api, { write: true, live: cfg.routeResyncLive === true || opts.live === true, reconcile: cfg.autoPruneMissingModels });
  }
  return registry || { version: 2, scannedAt: null, models: [] };
}

export async function reconcileAllowlists(api, registry = null, opts = {}) {
  const cfg = await getRuntimeConfig(api);
  if (cfg.autoPruneMissingModels === false && opts.prune !== true) return { ok: true, pruned: false, reason: 'autoPruneMissingModels disabled' };
  const current = registry || await readJson(paths(api).registry, { models: [] });
  const known = registryModelSet(current);
  const root = paths(api).root;
  const results = [];
  async function pruneFile(file, scope) {
    const before = await readJson(file, null);
    if (!before) return;
    const pruned = pruneAllowlist(before, known);
    const capability = applyCapabilityTiersToAllowlist(pruned.allowlist, current, cfg);
    const changed = pruned.changed || capability.changed;
    if (changed) await writeJson(file, capability.allowlist);
    results.push({ scope, file, changed, removed: pruned.removed, capabilityAssignments: capability.added });
  }
  await pruneFile(paths(api).allowlist, 'global');
  const agentsDir = path.join(root, 'agents');
  try {
    for (const entry of fsSync.readdirSync(agentsDir, { withFileTypes: true })) {
      if (entry.isDirectory()) await pruneFile(path.join(agentsDir, entry.name, 'model-allowlist.json'), `agent:${entry.name}`);
    }
  } catch {}
  return { ok: true, pruned: true, knownCount: known.size, results };
}

export function pruneAllowlist(input, knownModels) {
  const allowlist = normalizeAllowlist(input);
  const known = knownModels instanceof Set ? knownModels : new Set(knownModels || []);
  const removed = [];
  const keep = (m) => {
    if (known.has(m)) return true;
    removed.push(m);
    return false;
  };
  allowlist.models = allowlist.models.filter(keep);
  allowlist.blockedModels = allowlist.blockedModels.filter((m) => known.has(m));
  for (const tier of Object.keys(allowlist.tiers || {})) {
    allowlist.tiers[tier].models = (allowlist.tiers[tier].models || []).filter(keep);
  }
  allowlist.updatedAt = nowIso();
  return { allowlist, removed: unique(removed), changed: unique(removed).length > 0 };
}


export function applyCapabilityTiersToAllowlist(input, registry = { models: [] }, cfg = {}) {
  const allowlist = normalizeAllowlist(input);
  const autoAssign = cfg.autoAssignCapabilityTiers !== false;
  const autoAllow = cfg.autoAllowCapabilityTierModels === true;
  const threshold = Number(cfg.metadataLongContextThreshold || 1000000);
  const added = { allowed: [], long_context: [], multimodal: [] };
  if (!autoAssign && !autoAllow) return { allowlist, changed: false, added };

  const blockedModels = new Set(allowlist.blockedModels || []);
  const blockedProviders = new Set(allowlist.blockedProviders || []);
  const byRef = new Map((registry?.models || []).map((m) => [m.ref, m]));
  const allowed = new Set(allowlist.models || []);

  const refs = autoAllow ? [...byRef.keys()] : [...allowed].filter((ref) => byRef.has(ref));
  for (const ref of refs) {
    const model = byRef.get(ref);
    if (!model) continue;
    const provider = model.provider || ref.split('/')[0];
    if (blockedModels.has(ref) || blockedProviders.has(provider)) continue;
    const md = model.metadata || {};
    const context = extractContextWindow(md, ref);
    const isLong = context >= threshold || (model.suggestedTiers || []).includes('long_context');
    const isMulti = hasVisionSignal(md, ref) || (model.suggestedTiers || []).includes('multimodal');
    if (!isLong && !isMulti) continue;
    if (!allowed.has(ref)) {
      allowlist.models.push(ref);
      allowed.add(ref);
      added.allowed.push(ref);
    }
    if (isLong && !allowlist.tiers.long_context.models.includes(ref)) {
      allowlist.tiers.long_context.models.push(ref);
      added.long_context.push(ref);
    }
    if (isMulti && !allowlist.tiers.multimodal.models.includes(ref)) {
      allowlist.tiers.multimodal.models.push(ref);
      added.multimodal.push(ref);
    }
  }
  const changed = added.allowed.length + added.long_context.length + added.multimodal.length > 0;
  if (changed) allowlist.updatedAt = nowIso();
  return { allowlist, changed, added };
}

export function unavailableModelReason(ref, registry, cfg = {}) {
  if (cfg.allowStaleModelRouting || cfg.allowUndiscoveredModels) return null;
  const models = registry?.models || [];
  if (!models.length) return 'model registry is empty; run baton_scan_models or baton_resync_models';
  const entry = models.find((m) => m.ref === ref);
  if (!entry) return 'model not present in current Baton model registry';
  const provider = String(ref).split('/')[0];
  if (!registryProviderSet(registry).has(provider)) return 'model provider is not present in current registry';
  return null;
}

export function unique(arr) { return [...new Set((arr || []).filter(Boolean))]; }
export function asArray(v) { return Array.isArray(v) ? v : v ? [v] : []; }
export { TIERS };
