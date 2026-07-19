import { loadAllowlist, normalizeAllowlist, normalizeModelRef, saveAllowlist, scanModels, TIERS } from './models.js';
import { emptyRateState, quotaReport, routeModel } from './router.js';
import { getRuntimeConfig, normalizeRateLimits, normalizeWindowLimit, nowIso, paths, readJson, writeJson, withStateLock } from './state.js';

const MODES = ['quick','standard','careful','cheap','high-confidence','creative','private','rate-safe'];
const EFFORTS = ['none','minimal','low','medium','high','max','auto'];
const TOP_ITEMS = [
  ['status', 'Status and readiness'],
  ['scan', 'Scan/rescan OpenClaw models'],
  ['models', 'Model allowlist'],
  ['tiers', 'Tier assignment'],
  ['blocks', 'Provider/model blocks'],
  ['quotas', 'Rate limits: minute/hour/day'],
  ['mode', 'Runtime mode'],
  ['agent', 'Per-agent profile'],
  ['route', 'Test model route'],
  ['validate', 'Validate setup']
];

export async function openChatMenu(api, args = {}) {
  const key = menuKey(args);
  return withStateLock(api, 'chat-menu', async () => {
    const state = await readMenuState(api);
    const session = normalizeSession(state[key], args);
    session.agentId = args.agentId || session.agentId || 'global';
    session.section = args.section || 'main';
    const rendered = await renderSection(api, session, session.section);
    state[key] = { ...session, ...rendered.statePatch, updatedAt: nowIso() };
    await writeMenuState(api, state);
    return menuResult(rendered, state[key]);
  });
}

export async function selectChatMenu(api, args = {}) {
  const key = menuKey(args);
  return withStateLock(api, 'chat-menu', async () => {
    const state = await readMenuState(api);
    const session = normalizeSession(state[key], args);
    session.agentId = args.agentId || session.agentId || 'global';
    const input = String(args.value ?? args.selection ?? '').trim();
    if (!input) return menuResult(await renderSection(api, session, session.section || 'main', 'Please provide a menu number or value.'), session);

    let rendered;
    if (session.pending?.action) rendered = await handlePending(api, session, input);
    else rendered = await handleMenuSelection(api, session, input);
    const next = { ...session, ...rendered.statePatch, updatedAt: nowIso() };
    state[key] = next;
    await writeMenuState(api, state);
    return menuResult(rendered, next);
  });
}

async function handleMenuSelection(api, session, input) {
  const item = resolveItem(session.lastItems || [], input) || { action: input.toLowerCase() };
  switch (item.action) {
    case 'main': return renderSection(api, session, 'main');
    case 'status': return renderStatus(api, session);
    case 'scan': return scanNow(api, session);
    case 'models': return renderSection(api, session, 'models');
    case 'tiers': return renderSection(api, session, 'tiers');
    case 'blocks': return renderSection(api, session, 'blocks');
    case 'quotas': return renderSection(api, session, 'quotas');
    case 'mode': return renderSection(api, session, 'mode');
    case 'agent': return renderSection(api, session, 'agent');
    case 'route': return renderRoutePrompt(session);
    case 'validate': return renderValidate(api, session);
    case 'allow_models': return renderModelPicker(api, session, 'allow_models');
    case 'remove_models': return renderModelPicker(api, session, 'remove_models');
    case 'assign_tier': return renderTierPrompt(api, session);
    case 'unassign_tier': return renderUnassignTierPrompt(api, session);
    case 'suggested_tiers': return applySuggestedTiers(api, session);
    case 'block_provider': return renderSimplePrompt(session, 'block_provider', 'Reply with the provider to block, for example: openai');
    case 'unblock_provider': return renderProviderPicker(api, session, 'unblock_provider');
    case 'block_model': return renderModelPicker(api, session, 'block_model');
    case 'unblock_model': return renderModelPicker(api, session, 'unblock_model');
    case 'set_quota': return renderSimplePrompt(session, 'set_quota', 'Reply with: provider openai minute=20 hour=500 day=5000\nOr: model openai/gpt-5-mini minute=8 hour=160 day=1600');
    case 'clear_quota': return renderQuotaPicker(api, session, 'clear_quota');
    case 'set_mode': return renderModePicker(session);
    case 'set_reasoning': return renderSimplePrompt(session, 'set_reasoning', 'Reply with reasoning effort config, e.g. default=medium highRisk=max fast=low balanced=medium code=max strong_reasoning=high creative=high, or enabled=false');
    case 'set_agent': return renderSimplePrompt(session, 'set_agent', 'Reply with the main-agent/profile id to manage, for example: main or discord-agent');
    default: return renderSection(api, session, session.section || 'main', `Unknown selection: ${input}`);
  }
}

async function handlePending(api, session, input) {
  const action = session.pending.action;
  if (['allow_models','remove_models','block_model','unblock_model'].includes(action)) return applyModelSelection(api, session, input, action);
  if (action === 'unblock_provider') return applyProviderSelection(api, session, input, false);
  if (action === 'clear_quota') return applyClearQuota(api, session, input);
  if (action === 'assign_tier') return applyAssignTier(api, session, input, true);
  if (action === 'unassign_tier') return applyAssignTier(api, session, input, false);
  if (action === 'block_provider') return applyProviderText(api, session, input, true);
  if (action === 'set_quota') return applySetQuota(api, session, input);
  if (action === 'set_mode') return applyMode(api, session, input);
  if (action === 'set_reasoning') return applyReasoningPolicy(api, session, input);
  if (action === 'set_agent') return applyAgent(api, session, input);
  if (action === 'route') return applyRoute(api, session, input);
  return renderSection(api, { ...session, pending: null }, 'main', 'Cleared unknown pending menu action.');
}

async function renderSection(api, session, section = 'main', note = '') {
  if (section === 'models') return renderModelsMenu(api, session, note);
  if (section === 'tiers') return renderTiersMenu(api, session, note);
  if (section === 'blocks') return renderBlocksMenu(api, session, note);
  if (section === 'quotas') return renderQuotasMenu(api, session, note);
  if (section === 'mode') return renderModeMenu(api, session, note);
  if (section === 'agent') return renderAgentMenu(api, session, note);
  const items = TOP_ITEMS.map(([action, label], i) => ({ n: i + 1, action, label }));
  return {
    title: 'Baton chat menu',
    message: lines(note, `Baton chat menu | agent: ${session.agentId}`, numbered(items), 'Reply with a number, action name, or ask for a submenu.'),
    items,
    statePatch: { section: 'main', pending: null, lastItems: items }
  };
}

async function renderModelsMenu(api, session, note = '') {
  const p = paths(api, session.agentId);
  const registry = await readJson(p.registry, { models: [] });
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const items = [
    { n: 1, action: 'allow_models', label: 'Allow discovered model(s)' },
    { n: 2, action: 'remove_models', label: 'Remove allowed model(s)' },
    { n: 3, action: 'scan', label: 'Rescan models' },
    { n: 0, action: 'main', label: 'Back to main menu' }
  ];
  return {
    title: 'Baton model allowlist',
    message: lines(note, `Model allowlist | agent: ${session.agentId}`, `Discovered: ${(registry.models || []).length}`, `Allowed: ${allow.models.join(', ') || '(none)'}`, numbered(items)),
    items,
    statePatch: { section: 'models', pending: null, lastItems: items }
  };
}

async function renderTiersMenu(api, session, note = '') {
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const tierLines = TIERS.map((t) => `- ${t}: ${(allow.tiers[t]?.models || []).join(', ') || '(empty)'}`).join('\n');
  const items = [
    { n: 1, action: 'assign_tier', label: 'Add model(s) to a tier' },
    { n: 2, action: 'unassign_tier', label: 'Remove model(s) from a tier' },
    { n: 3, action: 'suggested_tiers', label: 'Apply suggested tiers for allowed models' },
    { n: 0, action: 'main', label: 'Back to main menu' }
  ];
  return { title: 'Baton tier assignment', message: lines(note, `Tier assignment | agent: ${session.agentId}`, tierLines, numbered(items)), items, statePatch: { section: 'tiers', pending: null, lastItems: items } };
}

async function renderBlocksMenu(api, session, note = '') {
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const items = [
    { n: 1, action: 'block_provider', label: 'Block provider' },
    { n: 2, action: 'unblock_provider', label: 'Unblock provider' },
    { n: 3, action: 'block_model', label: 'Block model' },
    { n: 4, action: 'unblock_model', label: 'Unblock model' },
    { n: 0, action: 'main', label: 'Back to main menu' }
  ];
  return { title: 'Baton provider/model blocks', message: lines(note, `Blocks | agent: ${session.agentId}`, `Blocked providers: ${allow.blockedProviders.join(', ') || '(none)'}`, `Blocked models: ${allow.blockedModels.join(', ') || '(none)'}`, numbered(items)), items, statePatch: { section: 'blocks', pending: null, lastItems: items } };
}

async function renderQuotasMenu(api, session, note = '') {
  const cfg = await getRuntimeConfig(api);
  const items = [
    { n: 1, action: 'set_quota', label: 'Set provider/model quota' },
    { n: 2, action: 'clear_quota', label: 'Clear provider/model quota' },
    { n: 3, action: 'status', label: 'Show quota usage/status' },
    { n: 0, action: 'main', label: 'Back to main menu' }
  ];
  return { title: 'Baton rate limits', message: lines(note, 'Rate limits', `Providers: ${JSON.stringify(cfg.rateLimits.providers || {})}`, `Models: ${JSON.stringify(cfg.rateLimits.models || {})}`, numbered(items)), items, statePatch: { section: 'quotas', pending: null, lastItems: items } };
}

async function renderModeMenu(api, session, note = '') {
  const cfg = await getRuntimeConfig(api);
  const items = [
    { n: 1, action: 'set_mode', label: 'Set runtime mode' },
    { n: 2, action: 'set_reasoning', label: 'Configure reasoning effort policy' },
    { n: 0, action: 'main', label: 'Back to main menu' }
  ];
  return { title: 'Baton runtime mode', message: lines(note, `Current mode: ${cfg.defaultMode}`, `Reasoning effort: ${JSON.stringify(cfg.reasoningEffort || {})}`, numbered(items)), items, statePatch: { section: 'mode', pending: null, lastItems: items } };
}

async function renderAgentMenu(api, session, note = '') {
  const items = [
    { n: 1, action: 'set_agent', label: 'Change active main-agent/profile id' },
    { n: 2, action: 'status', label: 'Show active profile status' },
    { n: 0, action: 'main', label: 'Back to main menu' }
  ];
  return { title: 'Baton per-agent profile', message: lines(note, `Active agent/profile: ${session.agentId}`, numbered(items)), items, statePatch: { section: 'agent', pending: null, lastItems: items } };
}

async function renderStatus(api, session) {
  const p = paths(api, session.agentId);
  const registry = await readJson(p.registry, { models: [] });
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const cfg = await getRuntimeConfig(api);
  const rate = await readJson(p.rateState, emptyRateState());
  const tierCoverage = Object.fromEntries(Object.entries(allow.tiers).map(([k, v]) => [k, (v.models || []).length]));
  return renderSection(api, session, 'main', [
    'Status',
    `Mode: ${cfg.defaultMode}`,
    `State: ${p.root}`,
    `Discovered: ${(registry.models || []).length}; allowed: ${allow.models.length}; active leases: ${(rate.leases || []).length}`,
    `Tier coverage: ${JSON.stringify(tierCoverage)}`,
    `Quota usage: ${JSON.stringify(quotaReport(rate, cfg))}`
  ].join('\n'));
}

async function renderValidate(api, session) {
  const p = paths(api, session.agentId);
  const registry = await readJson(p.registry, null);
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const issues = [];
  if (!registry) issues.push('No model registry found. Scan models.');
  if (!allow.models.length) issues.push('No allowed models. Add models to the allowlist.');
  for (const tier of ['balanced','strong_reasoning']) if (!allow.tiers[tier]?.models?.length) issues.push(`Critical tier ${tier} is empty.`);
  return renderSection(api, session, 'main', issues.length ? `Validation issues:\n- ${issues.join('\n- ')}` : 'Validation passed.');
}

async function scanNow(api, session) {
  const result = await scanModels(api, { live: true, write: true });
  return renderSection(api, session, 'models', `Scan complete. Discovered ${result.models.length} model(s).`);
}

async function renderModelPicker(api, session, action) {
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const registry = await registryModels(api);
  let refs;
  if (action === 'allow_models') refs = registry.map((m) => m.ref).filter((r) => !allow.models.includes(r));
  else if (action === 'remove_models') refs = allow.models;
  else if (action === 'block_model') refs = allow.models.filter((r) => !allow.blockedModels.includes(r));
  else refs = allow.blockedModels;
  const items = refs.map((ref, i) => ({ n: i + 1, action: 'select_ref', label: ref, value: ref }));
  return {
    title: 'Baton model picker',
    message: lines(`${modelActionLabel(action)} | agent: ${session.agentId}`, refs.length ? numbered(items) : 'No models available for this action.', 'Reply with numbers like 1,3 or refs. Use 0 to cancel.'),
    items,
    statePatch: { pending: { action }, lastItems: items }
  };
}

async function renderProviderPicker(api, session, action) {
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const refs = allow.blockedProviders || [];
  const items = refs.map((ref, i) => ({ n: i + 1, action: 'select_ref', label: ref, value: ref }));
  return { title: 'Baton provider picker', message: lines('Unblock provider', refs.length ? numbered(items) : 'No blocked providers.', 'Reply with a number/provider. Use 0 to cancel.'), items, statePatch: { pending: { action }, lastItems: items } };
}

async function renderQuotaPicker(api, session, action) {
  const cfg = await getRuntimeConfig(api);
  const entries = [
    ...Object.keys(cfg.rateLimits.providers || {}).map((name) => ({ scope: 'provider', name })),
    ...Object.keys(cfg.rateLimits.models || {}).map((name) => ({ scope: 'model', name }))
  ];
  const items = entries.map((q, i) => ({ n: i + 1, action: 'select_quota', label: `${q.scope} ${q.name}`, value: q }));
  return { title: 'Baton quota picker', message: lines('Clear quota', entries.length ? numbered(items) : 'No quotas configured.', 'Reply with a number. Use 0 to cancel.'), items, statePatch: { pending: { action }, lastItems: items } };
}

async function renderTierPrompt(api, session) {
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  return { title: 'Assign tier', message: lines('Reply with: tier model[,model...]', `Tiers: ${TIERS.join(', ')}`, `Allowed: ${allow.models.join(', ') || '(none)'}`, 'Example: creative openai/gpt-5-mini,anthropic/claude-sonnet'), statePatch: { pending: { action: 'assign_tier' }, lastItems: [] } };
}

async function renderUnassignTierPrompt(api, session) {
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const tierLines = TIERS.map((t) => `${t}: ${(allow.tiers[t]?.models || []).join(', ') || '(empty)'}`).join('\n');
  return { title: 'Remove tier assignment', message: lines('Reply with: tier model[,model...]', tierLines), statePatch: { pending: { action: 'unassign_tier' }, lastItems: [] } };
}

function renderSimplePrompt(session, action, prompt) {
  return { title: 'Baton input required', message: prompt, statePatch: { pending: { action }, lastItems: [] } };
}

function renderModePicker(session) {
  const items = MODES.map((m, i) => ({ n: i + 1, action: 'mode_value', label: m, value: m }));
  return { title: 'Set Baton mode', message: lines('Choose mode:', numbered(items), 'Reply with a number or mode name. Use 0 to cancel.'), items, statePatch: { pending: { action: 'set_mode' }, lastItems: items } };
}

function renderRoutePrompt(session) {
  return { title: 'Test model route', message: 'Reply with role/tier, for example: role=social_media_manager tier=creative or coder code', statePatch: { pending: { action: 'route' }, lastItems: [] } };
}

async function applyModelSelection(api, session, input, action) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, session.section || 'main', 'Cancelled.');
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const refs = selectedValues(session.lastItems || [], input).map(String).map((v) => requireModelRef(v));
  if (!refs.length) return { title: 'No selection', message: 'No valid model selected. Reply with menu numbers or provider/model refs.', statePatch: {} };
  for (const ref of refs) {
    if (action === 'allow_models') {
      await ensureModelMayBeAllowed(api, ref);
      if (!allow.models.includes(ref)) allow.models.push(ref);
    } else if (action === 'remove_models') removeModelEverywhere(allow, ref);
    else if (action === 'block_model') { if (!allow.blockedModels.includes(ref)) allow.blockedModels.push(ref); }
    else if (action === 'unblock_model') allow.blockedModels = allow.blockedModels.filter((m) => m !== ref);
  }
  await saveAllowlist(api, allow, session.agentId);
  return renderSection(api, { ...session, pending: null }, action.includes('model') ? 'models' : 'blocks', `${modelActionLabel(action)} complete: ${refs.join(', ')}`);
}

async function applyProviderSelection(api, session, input) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'blocks', 'Cancelled.');
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const providers = selectedValues(session.lastItems || [], input).map(String).map(sanitizeProvider);
  for (const p of providers) allow.blockedProviders = allow.blockedProviders.filter((x) => x !== p);
  await saveAllowlist(api, allow, session.agentId);
  return renderSection(api, { ...session, pending: null }, 'blocks', `Unblocked provider(s): ${providers.join(', ')}`);
}

async function applyProviderText(api, session, input, block) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'blocks', 'Cancelled.');
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const provider = sanitizeProvider(input);
  if (block && !allow.blockedProviders.includes(provider)) allow.blockedProviders.push(provider);
  if (!block) allow.blockedProviders = allow.blockedProviders.filter((p) => p !== provider);
  await saveAllowlist(api, allow, session.agentId);
  return renderSection(api, { ...session, pending: null }, 'blocks', `${block ? 'Blocked' : 'Unblocked'} provider: ${provider}`);
}

async function applyAssignTier(api, session, input, add) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'tiers', 'Cancelled.');
  const [tierRaw, ...rest] = input.trim().split(/\s+/);
  const tier = normalizeTier(tierRaw);
  if (!tier) return { title: 'Invalid tier', message: `Unknown tier. Use one of: ${TIERS.join(', ')}`, statePatch: {} };
  const refs = rest.join(' ').split(/[;,]/).map((s) => s.trim()).filter(Boolean).map(requireModelRef);
  if (!refs.length) return { title: 'Missing model', message: 'Add one or more provider/model refs after the tier.', statePatch: {} };
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  for (const ref of refs) {
    if (add) {
      await ensureModelMayBeAllowed(api, ref);
      if (!allow.models.includes(ref)) allow.models.push(ref);
      if (!allow.tiers[tier].models.includes(ref)) allow.tiers[tier].models.push(ref);
    } else allow.tiers[tier].models = allow.tiers[tier].models.filter((m) => m !== ref);
  }
  await saveAllowlist(api, allow, session.agentId);
  return renderSection(api, { ...session, pending: null }, 'tiers', `${add ? 'Assigned' : 'Removed'} ${refs.join(', ')} ${add ? 'to' : 'from'} ${tier}.`);
}

async function applySuggestedTiers(api, session) {
  const allow = normalizeAllowlist(await loadAllowlist(api, session.agentId));
  const registry = await registryModels(api);
  const byRef = new Map(registry.map((m) => [m.ref, m]));
  let changed = 0;
  for (const ref of allow.models) for (const tier of byRef.get(ref)?.suggestedTiers || []) {
    if (!allow.tiers[tier].models.includes(ref)) { allow.tiers[tier].models.push(ref); changed++; }
  }
  await saveAllowlist(api, allow, session.agentId);
  return renderSection(api, session, 'tiers', `Applied suggested tiers (${changed} assignment changes).`);
}

async function applySetQuota(api, session, input) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'quotas', 'Cancelled.');
  const parsed = parseQuotaInput(input);
  if (!parsed) return { title: 'Invalid quota', message: 'Use: provider openai minute=20 hour=500 day=5000 OR model openai/gpt-5-mini minute=8', statePatch: {} };
  const cfg = await getRuntimeConfig(api);
  const rateLimits = normalizeRateLimits(cfg.rateLimits);
  const limit = normalizeWindowLimit(parsed.limit);
  if (!limit.minute && !limit.hour && !limit.day) return { title: 'Invalid quota', message: 'Set at least one of minute, hour, or day greater than zero.', statePatch: {} };
  if (parsed.scope === 'provider') rateLimits.providers[parsed.name] = limit;
  else rateLimits.models[parsed.name] = limit;
  await writeJson(paths(api).config, { ...cfg, rateLimits, updatedAt: nowIso() });
  return renderSection(api, { ...session, pending: null }, 'quotas', `Saved ${parsed.scope} quota for ${parsed.name}: ${JSON.stringify(limit)}`);
}

async function applyClearQuota(api, session, input) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'quotas', 'Cancelled.');
  const values = selectedValues(session.lastItems || [], input);
  if (!values.length) return { title: 'No quota selected', message: 'Reply with a quota number to clear.', statePatch: {} };
  const cfg = await getRuntimeConfig(api);
  const rateLimits = normalizeRateLimits(cfg.rateLimits);
  for (const q of values) {
    if (q.scope === 'provider') delete rateLimits.providers[q.name];
    if (q.scope === 'model') delete rateLimits.models[q.name];
  }
  await writeJson(paths(api).config, { ...cfg, rateLimits, updatedAt: nowIso() });
  return renderSection(api, { ...session, pending: null }, 'quotas', `Cleared quota(s): ${values.map((q) => `${q.scope} ${q.name}`).join(', ')}`);
}

async function applyMode(api, session, input) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'mode', 'Cancelled.');
  const item = resolveItem(session.lastItems || [], input);
  const mode = item?.value || (MODES.includes(input) ? input : null);
  if (!mode) return { title: 'Invalid mode', message: `Choose one of: ${MODES.join(', ')}`, statePatch: {} };
  const cfg = await getRuntimeConfig(api);
  await writeJson(paths(api).config, { ...cfg, defaultMode: mode, updatedAt: nowIso() });
  return renderSection(api, { ...session, pending: null }, 'mode', `Mode set to ${mode}.`);
}


async function applyReasoningPolicy(api, session, input) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'mode', 'Cancelled.');
  const cfg = await getRuntimeConfig(api);
  const current = cfg.reasoningEffort || {};
  const next = {
    ...current,
    byTier: { ...(current.byTier || {}) },
    byRole: { ...(current.byRole || {}) }
  };
  for (const part of input.trim().split(/\s+/)) {
    const m = /^(enabled|default|highRisk|highRiskDefault|fast|balanced|code|long_context|strong_reasoning|creative|multimodal|planner_orchestrator|validator|security_reviewer|coder|researcher|writer)=(.+)$/i.exec(part);
    if (!m) continue;
    const key = m[1];
    const val = m[2];
    if (key === 'enabled') next.enabled = !['false','0','no','off'].includes(String(val).toLowerCase());
    else if (key === 'default' && EFFORTS.includes(val)) next.default = val;
    else if ((key === 'highRisk' || key === 'highRiskDefault') && EFFORTS.includes(val)) next.highRiskDefault = val;
    else if (['fast','balanced','code','long_context','strong_reasoning','creative','multimodal'].includes(key) && EFFORTS.includes(val)) next.byTier[key] = val;
    else if (EFFORTS.includes(val)) next.byRole[key] = val;
  }
  await writeJson(paths(api).config, { ...cfg, reasoningEffort: next, updatedAt: nowIso() });
  return renderSection(api, { ...session, pending: null }, 'mode', `Reasoning effort policy updated: ${JSON.stringify(next)}`);
}

async function applyAgent(api, session, input) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'agent', 'Cancelled.');
  const agentId = sanitizeId(input);
  const rendered = await renderSection(api, { ...session, agentId, pending: null }, 'agent', `Active Baton profile changed to ${agentId}.`);
  rendered.statePatch = { ...rendered.statePatch, agentId, pending: null };
  return rendered;
}

async function applyRoute(api, session, input) {
  if (isCancel(input)) return renderSection(api, { ...session, pending: null }, 'main', 'Cancelled.');
  const opts = parseRouteInput(input);
  const result = await routeModel(api, { ...opts, agentId: session.agentId, lease: false });
  return renderSection(api, { ...session, pending: null }, 'main', `Route test result:\n${JSON.stringify(result, null, 2)}`);
}

async function ensureModelMayBeAllowed(api, ref) {
  const cfg = await getRuntimeConfig(api);
  if (cfg.allowUndiscoveredModels) return;
  const registry = await readJson(paths(api).registry, null);
  const known = new Set((registry?.models || []).map((m) => m.ref));
  if (!known.has(ref)) throw new Error(`Model ${ref} was not discovered. Scan models first or enable allowUndiscoveredModels.`);
}

async function registryModels(api) {
  return (await readJson(paths(api).registry, { models: [] })).models || [];
}

function parseQuotaInput(input) {
  const parts = input.trim().split(/\s+/);
  const scope = parts.shift();
  if (!['provider','model'].includes(scope)) return null;
  const name = scope === 'model' ? requireModelRef(parts.shift()) : sanitizeProvider(parts.shift());
  const limit = {};
  for (const p of parts) {
    const m = /^(minute|hour|day)=(\d+)$/i.exec(p);
    if (m) limit[m[1].toLowerCase()] = Number(m[2]);
  }
  return { scope, name, limit };
}

function parseRouteInput(input) {
  const out = {};
  for (const part of input.trim().split(/\s+/)) {
    const m = /^(role|tier)=(.+)$/.exec(part);
    if (m) out[m[1]] = m[2];
    else if (TIERS.includes(part)) out.tier = part;
    else if (part) out.role = part;
  }
  return out;
}

function selectedValues(items, input) {
  const tokens = input.split(/[;,\s]+/).map((s) => s.trim()).filter(Boolean);
  const out = [];
  for (const token of tokens) {
    if (/^\d+-\d+$/.test(token)) {
      const [a,b] = token.split('-').map(Number); for (let n = Math.min(a,b); n <= Math.max(a,b); n++) pushItem(out, items, n);
    } else if (/^\d+$/.test(token)) pushItem(out, items, Number(token));
    else out.push(token);
  }
  return out.filter(Boolean);
}

function pushItem(out, items, n) {
  const item = items.find((i) => Number(i.n) === n);
  if (item?.value !== undefined) out.push(item.value); else if (item?.label) out.push(item.label);
}

function resolveItem(items, input) {
  const trimmed = String(input).trim();
  if (/^\d+$/.test(trimmed)) return items.find((i) => Number(i.n) === Number(trimmed));
  const key = trimmed.toLowerCase().replace(/\s+/g, '_');
  return items.find((i) => i.action === key || String(i.label || '').toLowerCase() === trimmed.toLowerCase());
}

function removeModelEverywhere(allow, ref) {
  allow.models = allow.models.filter((m) => m !== ref);
  allow.blockedModels = allow.blockedModels.filter((m) => m !== ref);
  for (const tier of Object.keys(allow.tiers)) allow.tiers[tier].models = allow.tiers[tier].models.filter((m) => m !== ref);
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

function sanitizeId(id) {
  return String(id || 'global').replace(/[^a-zA-Z0-9_.-]/g, '_').slice(0, 120) || 'global';
}

function normalizeTier(tier) { return TIERS.includes(tier) ? tier : null; }
function isCancel(input) { return ['0','cancel','back','q','quit'].includes(String(input).trim().toLowerCase()); }
function modelActionLabel(action) { return ({ allow_models: 'Allow models', remove_models: 'Remove models', block_model: 'Block model', unblock_model: 'Unblock model' }[action] || action); }
function numbered(items) { return items.map((i) => `${i.n}) ${i.label}`).join('\n'); }
function lines(...parts) { return parts.filter(Boolean).join('\n\n'); }
function menuKey(args) { return `${sanitizeId(args.agentId || 'global')}:${sanitizeId(args.sessionId || args.threadId || 'default')}`; }
function normalizeSession(session = {}, args = {}) { return { agentId: args.agentId || session.agentId || 'global', section: session.section || 'main', pending: session.pending || null, lastItems: session.lastItems || [] }; }
function menuResult(rendered, session) { return { ok: true, title: rendered.title, message: rendered.message, agentId: session.agentId, section: session.section, pending: session.pending || null, items: rendered.items || session.lastItems || [] }; }
async function readMenuState(api) { return readJson(menuStatePath(api), {}); }
async function writeMenuState(api, state) { await writeJson(menuStatePath(api), state); }
function menuStatePath(api) { return `${paths(api).root}/runtime/chat-menu-state.json`; }
