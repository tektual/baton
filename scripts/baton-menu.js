#!/usr/bin/env node
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import path from 'node:path';
import { scanModels, loadAllowlist, saveAllowlist, normalizeAllowlist, TIERS } from '../src/services/models.js';
import { getRuntimeConfig, normalizeRateLimits, normalizeWindowLimit, paths, readJson, writeJson, nowIso, BATON_VERSION } from '../src/services/state.js';
import { emptyRateState, quotaReport, routeModel } from '../src/services/router.js';

const MODES = ['quick','standard','careful','cheap','high-confidence','creative','private','rate-safe'];
const EFFORTS = ['none','minimal','low','medium','high','max','auto'];
const rl = readline.createInterface({ input, output });

const args = parseArgs(process.argv.slice(2));
const api = {
  pluginConfig: {
    stateDir: args.stateDir,
    openclawConfigPath: args.config,
    allowUndiscoveredModels: args.allowUndiscovered === true,
    allowCustomConfigPath: false
  },
  config: {}
};
let agentId = args.agentId || 'global';

main().catch((err) => {
  console.error(`\nBaton menu failed: ${err.message}`);
  process.exitCode = 1;
}).finally(() => rl.close());

async function main() {
  banner();
  if (args.once === 'status') { await showStatus(); return; }
  if (args.once === 'scan') { await scanModels(api, { live: args.live !== false, write: true }).then((r) => { console.log(`Discovered ${r.models.length} model(s).`); printModels(r.models); }); return; }
  if (args.once === 'wizard') { await setupWizard(); return; }
  while (true) {
    console.log(`\nMain menu  | agent: ${agentId}`);
    console.log('1) Setup wizard');
    console.log('2) Scan/rescan OpenClaw models');
    console.log('3) Model allowlist');
    console.log('4) Tier assignment');
    console.log('5) Blocks: providers/models');
    console.log('6) Rate limits: per minute/hour/day');
    console.log('7) Runtime config: mode/concurrency');
    console.log('8) Per-agent profile');
    console.log('9) Status and validation');
    console.log('0) Exit');
    const choice = await ask('Choose: ');
    if (choice === '0' || /^q/i.test(choice)) return;
    if (choice === '1') await setupWizard();
    else if (choice === '2') await scanFlow();
    else if (choice === '3') await allowlistMenu();
    else if (choice === '4') await tierMenu();
    else if (choice === '5') await blockMenu();
    else if (choice === '6') await rateLimitMenu();
    else if (choice === '7') await runtimeConfigMenu();
    else if (choice === '8') await agentProfileMenu();
    else if (choice === '9') await showStatus();
  }
}

function banner() {
  console.log(`Baton interactive menu v${BATON_VERSION}`);
  console.log('Configure model selection, tiers, quotas, runtime mode, and per-agent profiles.');
  console.log(`State: ${paths(api).root}`);
}

async function setupWizard() {
  console.log('\nSetup wizard');
  await scanFlow({ quiet: false });
  const registry = await registryModels();
  if (!registry.length) {
    console.log('No models discovered. Set --config /path/to/openclaw.json or OPENCLAW_CONFIG_PATH, then scan again.');
    return;
  }
  const allow = normalizeAllowlist(await loadAllowlist(api, agentId));
  const selected = await pickModels(registry, 'Select models Baton may use');
  for (const m of selected) if (!allow.models.includes(m.ref)) allow.models.push(m.ref);
  for (const m of selected) for (const tier of m.suggestedTiers || ['balanced']) addTierModel(allow, tier, m.ref);
  await saveAllowlist(api, allow, agentId);
  console.log(`Allowed ${selected.length} model(s) for ${agentId}. Suggested tiers were applied.`);
  if (await confirm('Set rate-safe mode now?')) await setMode('rate-safe');
  if (await confirm('Configure provider/model request quotas now?')) await rateLimitMenu();
  await showStatus();
}

async function scanFlow() {
  const live = await confirm('Include live `openclaw models list --json` scan when available?', true);
  const result = await scanModels(api, { live, write: true });
  console.log(`Discovered ${result.models.length} model(s).`);
  printModels(result.models);
}

async function allowlistMenu() {
  while (true) {
    const allow = normalizeAllowlist(await loadAllowlist(api, agentId));
    console.log(`\nModel allowlist | agent: ${agentId}`);
    console.log(`Allowed: ${allow.models.length ? allow.models.join(', ') : '(none)'}`);
    console.log('1) Add discovered models');
    console.log('2) Remove allowed models');
    console.log('3) Show discovered and allowed models');
    console.log('0) Back');
    const choice = await ask('Choose: ');
    if (choice === '0') return;
    if (choice === '1') {
      const registry = await registryModels();
      const selected = await pickModels(registry, 'Select discovered models to allow');
      for (const m of selected) if (!allow.models.includes(m.ref)) allow.models.push(m.ref);
      await saveAllowlist(api, allow, agentId);
      console.log(`Allowed ${selected.length} model(s).`);
    } else if (choice === '2') {
      const selected = await pickRefs(allow.models, 'Select allowed models to remove');
      for (const ref of selected) removeModelEverywhere(allow, ref);
      await saveAllowlist(api, allow, agentId);
      console.log(`Removed ${selected.length} model(s).`);
    } else if (choice === '3') {
      printModels(await registryModels());
      console.log('\nAllowed:', allow.models.length ? allow.models.join(', ') : '(none)');
    }
  }
}

async function tierMenu() {
  while (true) {
    const allow = normalizeAllowlist(await loadAllowlist(api, agentId));
    console.log(`\nTier assignment | agent: ${agentId}`);
    for (const tier of TIERS) console.log(`- ${tier}: ${(allow.tiers[tier].models || []).join(', ') || '(empty)'}`);
    console.log('1) Add model(s) to tier');
    console.log('2) Remove model(s) from tier');
    console.log('3) Apply suggested tiers for allowed models');
    console.log('0) Back');
    const choice = await ask('Choose: ');
    if (choice === '0') return;
    if (choice === '1' || choice === '2') {
      const tier = await pickTier();
      const refs = choice === '1' ? allow.models : (allow.tiers[tier].models || []);
      const selected = await pickRefs(refs, choice === '1' ? 'Select allowed models to add' : 'Select tier models to remove');
      for (const ref of selected) {
        if (choice === '1') addTierModel(allow, tier, ref);
        else allow.tiers[tier].models = allow.tiers[tier].models.filter((m) => m !== ref);
      }
      await saveAllowlist(api, allow, agentId);
    } else if (choice === '3') {
      const registry = await registryModels();
      const byRef = new Map(registry.map((m) => [m.ref, m]));
      for (const ref of allow.models) for (const tier of byRef.get(ref)?.suggestedTiers || []) addTierModel(allow, tier, ref);
      await saveAllowlist(api, allow, agentId);
      console.log('Suggested tiers applied.');
    }
  }
}

async function blockMenu() {
  while (true) {
    const allow = normalizeAllowlist(await loadAllowlist(api, agentId));
    console.log(`\nBlocks | agent: ${agentId}`);
    console.log(`Blocked providers: ${allow.blockedProviders.join(', ') || '(none)'}`);
    console.log(`Blocked models: ${allow.blockedModels.join(', ') || '(none)'}`);
    console.log('1) Block provider');
    console.log('2) Unblock provider');
    console.log('3) Block model');
    console.log('4) Unblock model');
    console.log('0) Back');
    const choice = await ask('Choose: ');
    if (choice === '0') return;
    if (choice === '1') {
      const provider = await pickProviderOrType();
      if (provider && !allow.blockedProviders.includes(provider)) allow.blockedProviders.push(provider);
    } else if (choice === '2') {
      const [provider] = await pickRefs(allow.blockedProviders, 'Select provider to unblock');
      allow.blockedProviders = allow.blockedProviders.filter((p) => p !== provider);
    } else if (choice === '3') {
      const [ref] = await pickRefs(allow.models, 'Select model to block');
      if (ref && !allow.blockedModels.includes(ref)) allow.blockedModels.push(ref);
    } else if (choice === '4') {
      const [ref] = await pickRefs(allow.blockedModels, 'Select model to unblock');
      allow.blockedModels = allow.blockedModels.filter((m) => m !== ref);
    }
    await saveAllowlist(api, allow, agentId);
  }
}

async function rateLimitMenu() {
  while (true) {
    const cfg = await getRuntimeConfig(api);
    console.log('\nRate limits');
    console.log('Provider limits:', JSON.stringify(cfg.rateLimits.providers || {}, null, 2));
    console.log('Model limits:', JSON.stringify(cfg.rateLimits.models || {}, null, 2));
    console.log('1) Set provider limit');
    console.log('2) Set model limit');
    console.log('3) Clear provider limit');
    console.log('4) Clear model limit');
    console.log('5) Show quota usage');
    console.log('0) Back');
    const choice = await ask('Choose: ');
    if (choice === '0') return;
    if (choice === '1' || choice === '2') await setRateLimit(choice === '1' ? 'provider' : 'model');
    else if (choice === '3' || choice === '4') await clearRateLimit(choice === '3' ? 'provider' : 'model');
    else if (choice === '5') await showQuotaUsage();
  }
}

async function setRateLimit(scope) {
  const cfg = await getRuntimeConfig(api);
  const rateLimits = normalizeRateLimits(cfg.rateLimits);
  const name = scope === 'provider' ? await pickProviderOrType() : await pickModelOrType();
  if (!name) return;
  const minute = await askInt('Max requests per minute (blank = no limit): ', 0);
  const hour = await askInt('Max requests per hour (blank = no limit): ', 0);
  const day = await askInt('Max requests per day (blank = no limit): ', 0);
  const limit = normalizeWindowLimit({ minute, hour, day });
  if (!limit.minute && !limit.hour && !limit.day) { console.log('No limit set.'); return; }
  if (scope === 'provider') rateLimits.providers[name] = limit;
  else rateLimits.models[name] = limit;
  await writeJson(paths(api).config, { ...cfg, rateLimits, updatedAt: nowIso() });
  console.log(`Saved ${scope} limit for ${name}: ${JSON.stringify(limit)}`);
}

async function clearRateLimit(scope) {
  const cfg = await getRuntimeConfig(api);
  const rateLimits = normalizeRateLimits(cfg.rateLimits);
  const keys = Object.keys(scope === 'provider' ? rateLimits.providers : rateLimits.models);
  const [key] = await pickRefs(keys, `Select ${scope} quota to clear`);
  if (!key) return;
  if (scope === 'provider') delete rateLimits.providers[key]; else delete rateLimits.models[key];
  await writeJson(paths(api).config, { ...cfg, rateLimits, updatedAt: nowIso() });
  console.log(`Cleared ${scope} limit for ${key}.`);
}

async function runtimeConfigMenu() {
  while (true) {
    const cfg = await getRuntimeConfig(api);
    console.log('\nRuntime config');
    console.log(JSON.stringify({ defaultMode: cfg.defaultMode, maxConcurrentPerProvider: cfg.maxConcurrentPerProvider, maxConcurrentPerModel: cfg.maxConcurrentPerModel, leaseTtlMs: cfg.leaseTtlMs, cooldownMsAfter429: cfg.cooldownMsAfter429, cooldownMsAfterTimeout: cfg.cooldownMsAfterTimeout, reasoningEffort: cfg.reasoningEffort }, null, 2));
    console.log('1) Set mode');
    console.log('2) Set concurrency');
    console.log('3) Set cooldowns');
    console.log('4) Test route model');
    console.log('5) Configure reasoning effort');
    console.log('0) Back');
    const choice = await ask('Choose: ');
    if (choice === '0') return;
    if (choice === '1') await setMode(await pickMode());
    else if (choice === '2') {
      const maxConcurrentPerProvider = await askInt('Max concurrent per provider: ', cfg.maxConcurrentPerProvider);
      const maxConcurrentPerModel = await askInt('Max concurrent per model: ', cfg.maxConcurrentPerModel);
      await writeJson(paths(api).config, { ...cfg, maxConcurrentPerProvider, maxConcurrentPerModel, updatedAt: nowIso() });
    } else if (choice === '3') {
      const cooldownMsAfter429 = await askInt('Cooldown ms after 429: ', cfg.cooldownMsAfter429);
      const cooldownMsAfterTimeout = await askInt('Cooldown ms after timeout: ', cfg.cooldownMsAfterTimeout);
      await writeJson(paths(api).config, { ...cfg, cooldownMsAfter429, cooldownMsAfterTimeout, updatedAt: nowIso() });
    } else if (choice === '4') {
      const role = await ask('Role (blank=worker): ') || 'worker';
      const result = await routeModel(api, { role, agentId, lease: false });
      console.log(JSON.stringify(result, null, 2));
    } else if (choice === '5') await reasoningEffortMenu();
  }
}

async function reasoningEffortMenu() {
  const cfg = await getRuntimeConfig(api);
  const current = cfg.reasoningEffort || {};
  console.log('\nReasoning effort policy');
  console.log(JSON.stringify(current, null, 2));
  const enabledRaw = await ask(`Enabled? (yes/no, blank=${current.enabled !== false ? 'yes' : 'no'}): `);
  const enabled = enabledRaw ? !/^n|false|0|off$/i.test(enabledRaw.trim()) : current.enabled !== false;
  const def = await pickOne(EFFORTS, `Default effort (current=${current.default || 'medium'})`) || current.default || 'medium';
  const highRiskDefault = await pickOne(EFFORTS, `High-risk effort (current=${current.highRiskDefault || 'max'})`) || current.highRiskDefault || 'max';
  const byTier = { ...(current.byTier || {}) };
  for (const tier of ['fast','balanced','code','long_context','strong_reasoning','creative','multimodal']) {
    const val = await pickOne(EFFORTS, `${tier} effort (current=${byTier[tier] || ''}; blank keeps current)`) || byTier[tier];
    if (val) byTier[tier] = val;
  }
  const reasoningEffort = { ...current, enabled, default: def, highRiskDefault, byTier };
  await writeJson(paths(api).config, { ...cfg, reasoningEffort, updatedAt: nowIso() });
  console.log('Saved reasoning effort policy.');
}

async function agentProfileMenu() {
  while (true) {
    console.log(`\nPer-agent profile | current: ${agentId}`);
    console.log('1) Change active agent id');
    console.log('2) Copy global allowlist into current agent profile');
    console.log('3) Clear current agent override file');
    console.log('0) Back');
    const choice = await ask('Choose: ');
    if (choice === '0') return;
    if (choice === '1') agentId = (await ask('Agent id: ')).trim() || 'global';
    else if (choice === '2') {
      const global = normalizeAllowlist(await loadAllowlist(api, 'global'));
      await saveAllowlist(api, global, agentId);
      console.log(`Copied global allowlist into ${agentId}.`);
    } else if (choice === '3') {
      if (agentId === 'global') { console.log('Global profile cannot be cleared here.'); continue; }
      await writeJson(paths(api, agentId).agentAllowlist, null);
      console.log(`Cleared ${agentId} override by writing null. Remove the file manually if preferred.`);
    }
  }
}

async function showStatus() {
  const p = paths(api, agentId);
  const registry = await readJson(p.registry, { models: [] });
  const allow = normalizeAllowlist(await loadAllowlist(api, agentId));
  const cfg = await getRuntimeConfig(api);
  const rate = await readJson(p.rateState, emptyRateState());
  const issues = [];
  if (!registry.models.length) issues.push('No model registry. Run scan/rescan.');
  if (!allow.models.length) issues.push('No allowed models. Add discovered models.');
  for (const tier of ['balanced','strong_reasoning']) if (!allow.tiers[tier].models.length) issues.push(`Tier ${tier} is empty.`);
  console.log('\nStatus');
  console.log(JSON.stringify({ version: BATON_VERSION, agentId, stateDir: p.root, config: { defaultMode: cfg.defaultMode, maxConcurrentPerProvider: cfg.maxConcurrentPerProvider, maxConcurrentPerModel: cfg.maxConcurrentPerModel, rateLimits: cfg.rateLimits }, discovered: registry.models.length, allowed: allow.models.length, tierCoverage: Object.fromEntries(TIERS.map((t) => [t, allow.tiers[t].models.length])), activeLeases: (rate.leases || []).length, quotaUsage: quotaReport(rate, cfg), issues }, null, 2));
}

async function showQuotaUsage() {
  const cfg = await getRuntimeConfig(api);
  const rate = await readJson(paths(api).rateState, emptyRateState());
  console.log(JSON.stringify(quotaReport(rate, cfg), null, 2));
}

async function registryModels() {
  const registry = await readJson(paths(api).registry, { models: [] });
  return registry.models || [];
}

async function setMode(mode) {
  const cfg = await getRuntimeConfig(api);
  await writeJson(paths(api).config, { ...cfg, defaultMode: mode, updatedAt: nowIso() });
  console.log(`Mode set to ${mode}.`);
}

async function pickMode() {
  return await pickOne(MODES, 'Select mode') || 'standard';
}

async function pickTier() {
  return await pickOne(TIERS, 'Select tier') || 'balanced';
}

async function pickProviderOrType() {
  const models = await registryModels();
  const providers = [...new Set(models.map((m) => m.provider || m.ref.split('/')[0]))].sort();
  const picked = await pickOne([...providers, '<type manually>'], 'Select provider');
  if (picked === '<type manually>') return sanitizeProvider(await ask('Provider name: '));
  return picked;
}

async function pickModelOrType() {
  const allow = normalizeAllowlist(await loadAllowlist(api, agentId));
  const picked = await pickOne([...allow.models, '<type manually>'], 'Select model');
  if (picked === '<type manually>') return requireModelRef(await ask('Model ref provider/model: '));
  return picked;
}

async function pickModels(models, title) {
  if (!models.length) return [];
  printModels(models);
  const indexes = await pickIndexes(models.length, `${title} (numbers, comma/ranges, blank=none, all=all): `);
  return indexes.map((i) => models[i]);
}

async function pickRefs(refs, title) {
  const rows = [...new Set((refs || []).filter(Boolean))];
  if (!rows.length) { console.log('Nothing to select.'); return []; }
  rows.forEach((v, i) => console.log(`${i + 1}) ${v}`));
  const indexes = await pickIndexes(rows.length, `${title} (numbers, comma/ranges, blank=none): `);
  return indexes.map((i) => rows[i]);
}

async function pickOne(rows, title) {
  if (!rows.length) { console.log('Nothing to select.'); return null; }
  rows.forEach((v, i) => console.log(`${i + 1}) ${v}`));
  const answer = await ask(`${title} [1-${rows.length}]: `);
  const idx = Number(answer) - 1;
  return idx >= 0 && idx < rows.length ? rows[idx] : null;
}

async function pickIndexes(max, prompt) {
  const answer = (await ask(prompt)).trim().toLowerCase();
  if (!answer) return [];
  if (answer === 'all') return [...Array(max).keys()];
  const out = new Set();
  for (const part of answer.split(/[ ,]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)-(\d+)$/);
    if (m) {
      const a = Number(m[1]), b = Number(m[2]);
      for (let n = Math.min(a,b); n <= Math.max(a,b); n++) if (n >= 1 && n <= max) out.add(n - 1);
    } else {
      const n = Number(part); if (n >= 1 && n <= max) out.add(n - 1);
    }
  }
  return [...out];
}

function printModels(models) {
  if (!models.length) { console.log('(no models)'); return; }
  models.forEach((m, i) => console.log(`${i + 1}) ${m.ref}  [${(m.suggestedTiers || []).join(', ') || 'balanced'}]${m.live ? ' live' : ''}`));
}

function addTierModel(allow, tier, ref) {
  if (!allow.tiers[tier]) return;
  if (!allow.tiers[tier].models.includes(ref)) allow.tiers[tier].models.push(ref);
}

function removeModelEverywhere(allow, ref) {
  allow.models = allow.models.filter((m) => m !== ref);
  allow.blockedModels = allow.blockedModels.filter((m) => m !== ref);
  for (const tier of TIERS) allow.tiers[tier].models = allow.tiers[tier].models.filter((m) => m !== ref);
}

async function ask(prompt) { return (await rl.question(prompt)).trim(); }
async function confirm(prompt, defaultValue = false) {
  const suffix = defaultValue ? ' [Y/n]: ' : ' [y/N]: ';
  const a = (await ask(prompt + suffix)).toLowerCase();
  if (!a) return defaultValue;
  return ['y','yes'].includes(a);
}
async function askInt(prompt, fallback = 0) {
  const a = await ask(prompt);
  if (!a) return fallback;
  const n = Number(a);
  return Number.isFinite(n) && n >= 0 ? Math.trunc(n) : fallback;
}

function requireModelRef(model) {
  const ref = String(model || '').trim();
  if (!/^[^/\s]+\/.+/.test(ref)) throw new Error(`Invalid model ref "${model}". Expected provider/model.`);
  return ref;
}
function sanitizeProvider(provider) {
  const p = String(provider || '').trim();
  if (!/^[A-Za-z0-9_.-]+$/.test(p)) throw new Error(`Invalid provider "${provider}".`);
  return p;
}
function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--config') out.config = argv[++i];
    else if (a === '--state-dir') out.stateDir = argv[++i];
    else if (a === '--agent-id') out.agentId = argv[++i];
    else if (a === '--allow-undiscovered') out.allowUndiscovered = true;
    else if (a === '--status') out.once = 'status';
    else if (a === '--scan') out.once = 'scan';
    else if (a === '--live') out.live = true;
    else if (a === '--no-live') out.live = false;
    else if (a === '--wizard') out.once = 'wizard';
    else if (a === '--help' || a === '-h') {
      console.log(`Usage: baton-menu [--config openclaw.json] [--state-dir DIR] [--agent-id ID] [--wizard|--status|--scan]\n\nInteractive menu for Baton model selection, tiers, rate limits, mode, and per-agent profiles. Use --scan --no-live for a non-interactive model rescan.`);
      process.exit(0);
    }
  }
  if (out.config) out.config = path.resolve(out.config);
  if (out.stateDir) out.stateDir = path.resolve(out.stateDir);
  return out;
}
