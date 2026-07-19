import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { applyCapabilityTiersToAllowlist, applyRecencyPrioritization, collectFromConfig, enrichReleaseMetadata, inferReleaseDate, modelMetadataCoverage, suggestTiers } from '../src/services/models.js';
import { routeModel } from '../src/services/router.js';

const root = path.resolve(new URL('..', import.meta.url).pathname);
let errors = 0;
async function ok(condition, message) {
  if (condition) console.log(`✅ ${message}`);
  else { console.error(`❌ ${message}`); errors++; }
}
async function exists(rel) {
  try { await fs.access(path.join(root, rel)); return true; } catch { return false; }
}

const manifest = JSON.parse(await fs.readFile(path.join(root, 'openclaw.plugin.json'), 'utf8'));
const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const expectedTools = [
  'baton_plan','baton_route_model','baton_release_lease','baton_scan_models','baton_resync_models','baton_list_models','baton_allow_model','baton_remove_model','baton_block_model','baton_unblock_model','baton_block_provider','baton_unblock_provider','baton_assign_tier','baton_set_mode','baton_set_rate_limit','baton_clear_rate_limit','baton_chat_menu','baton_chat_menu_select','baton_status','baton_validate'
];
await ok(pkg.name === '@tektual/openclaw-plugin-baton', 'package scope/name is @tektual/openclaw-plugin-baton');
await ok(pkg.author === 'tektual', 'package author is tektual');
await ok(manifest.developer === 'tektual' && manifest.publisher === 'tektual', 'plugin developer/publisher is tektual');
await ok(manifest.id === 'baton', 'manifest id is baton');
await ok(manifest.version === pkg.version, 'manifest/package versions match');
const indexSource = await fs.readFile(path.join(root, 'src/index.js'), 'utf8');
const stateSource = await fs.readFile(path.join(root, 'src/services/state.js'), 'utf8');
await ok(indexSource.includes(`version: '${pkg.version}'`), 'plugin runtime version matches package');
await ok(stateSource.includes(`BATON_VERSION = '${pkg.version}'`), 'state runtime version matches package');
await ok(manifest.configSchema?.additionalProperties === false, 'manifest config schema is strict');
await ok(manifest.configSchema?.properties?.allowCustomConfigPath?.default === false, 'custom config path scanning is disabled by default');
await ok(manifest.configSchema?.properties?.allowUndiscoveredModels?.default === false, 'undiscovered model allowlisting is disabled by default');
await ok(manifest.configSchema?.properties?.allowStaleModelRouting?.default === false, 'stale model routing is disabled by default');
await ok(manifest.configSchema?.properties?.autoResyncBeforeRoute?.default === true, 'auto resync before stale routing is enabled by default');
await ok(manifest.configSchema?.properties?.validateRegistryOnRoute?.default === true, 'registry validation before every route is enabled by default');
await ok(manifest.configSchema?.properties?.routeResyncLive?.default === false, 'live route resync is disabled by default to avoid CLI overhead');
await ok(manifest.configSchema?.properties?.autoPruneMissingModels?.default === true, 'auto pruning stale models is enabled by default');
await ok(Boolean(manifest.configSchema?.properties?.rateLimits), 'manifest declares rateLimits config schema');
await ok(manifest.configSchema?.properties?.prioritizeRecentModels?.default === true, 'recent-model prioritization is enabled by default');
await ok(manifest.configSchema?.properties?.modelRecencyPreferredFraction?.default === 0.3, 'newest 30% preferred fraction is the default');
await ok(manifest.configSchema?.properties?.autoAssignCapabilityTiers?.default === true, 'capability tier auto-assignment for allowed models is enabled by default');
await ok(manifest.configSchema?.properties?.autoAllowCapabilityTierModels?.default === false, 'capability tier models are not auto-allowed by default');
await ok(manifest.configSchema?.properties?.metadataLongContextThreshold?.default === 1000000, 'long-context metadata threshold defaults to 1M tokens');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.enabled === true, 'reasoning effort policy is enabled by default');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.highRiskDefault === 'max', 'high-risk reasoning effort defaults to max');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byTier?.code === 'max', 'coding tier defaults to max reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byTier?.creative === 'high', 'creative tier defaults to high reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byRole?.coder === 'max', 'coder role defaults to max reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byRole?.creative_director === 'max', 'creative director defaults to max reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byRole?.designer === 'max', 'designer role defaults to max reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byRole?.ux_designer === 'max', 'UX designer role defaults to max reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byRole?.ui_designer === 'max', 'UI designer role defaults to max reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byRole?.product_designer === 'max', 'product designer role defaults to max reasoning effort');
await ok(manifest.configSchema?.properties?.reasoningEffort?.default?.byRole?.art_director === 'max', 'art director role defaults to max reasoning effort');


await ok(manifest.activation?.onStartup === true, 'manifest activation is explicit');
await ok(expectedTools.every((t) => manifest.contracts?.tools?.includes(t)), 'manifest declares all Baton tool contracts');
await ok(Array.isArray(manifest.skills) && manifest.skills.includes('skills/baton'), 'manifest ships Baton skill');
await ok(pkg.openclaw?.extensions?.includes('./src/index.js'), 'package declares OpenClaw extension entry');
await ok((pkg.files || []).includes('scripts'), 'package includes scripts in npm files');
await ok(pkg.scripts?.menu === 'node scripts/baton-menu.js', 'package exposes npm run menu');
await ok(pkg.scripts?.setup === 'node scripts/baton-menu.js --wizard', 'package exposes npm run setup');
await ok(pkg.bin?.['baton-menu'] === './scripts/baton-menu.js', 'package exposes baton-menu binary');
await ok(Boolean(pkg.openclaw?.compat?.pluginApi), 'package declares plugin API compatibility');
await ok(Boolean(pkg.openclaw?.compat?.minGatewayVersion), 'package declares minimum Gateway compatibility');
await ok(Boolean(pkg.openclaw?.build?.openclawVersion), 'package declares openclaw.build.openclawVersion');
await ok(Boolean(pkg.openclaw?.build?.pluginSdkVersion), 'package declares openclaw.build.pluginSdkVersion');
await ok(pkg.openclaw?.build?.openclawVersion === '2026.7.1', 'OpenClaw build version is 2026.7.1');
await ok(await exists('package.json'), 'package.json exists');
await ok(await exists('src/index.js'), 'plugin entry exists');
await ok(await exists('skills/baton/SKILL.md'), 'skill shim exists');
for (const rel of [
  'src/services/jsonish.js',
  'src/services/models.js',
  'src/services/planner.js',
  'src/services/router.js',
  'src/services/chat-menu.js',
  'src/services/state.js',
  'src/tools/baton-tools.js',
  'README.md',
  'SECURITY.md',
  'MIGRATION.md',
  'docs/architecture.md',
  'docs/menu.md',
  'docs/model-metadata.md',
  'docs/reasoning-effort.md',
  'examples/menu-quickstart.md',
  'scripts/baton-menu.js'
]) await ok(await exists(rel), `${rel} exists`);

const allSource = await fs.readFile(path.join(root, 'src/services/jsonish.js'), 'utf8');
await ok(!/Function\s*\(|eval\s*\(/.test(allSource), 'json parser has no eval/Function');
const toolsSource = await fs.readFile(path.join(root, 'src/tools/baton-tools.js'), 'utf8');
await ok(!/@sinclair\/typebox/.test(toolsSource), 'runtime has no TypeBox package dependency');
const menuSource = await fs.readFile(path.join(root, 'scripts/baton-menu.js'), 'utf8');
await ok(/readline/.test(menuSource), 'interactive menu uses Node readline');
await ok(!/from ['"](?:inquirer|prompts|enquirer)['"]/.test(menuSource), 'interactive menu has no prompt package dependency');
await ok(/scanModels/.test(menuSource) && /rateLimitMenu/.test(menuSource), 'interactive menu covers model scan and rate limits');
await ok(expectedTools.every((t) => toolsSource.includes(`'${t}'`)), 'source defines all contracted tools');
await ok(/execute\(callIdOrArgs, maybeArgs\)/.test(toolsSource), 'tool execute wrapper supports OpenClaw execute(id, params) signature');
await ok(/structuredContent/.test(toolsSource), 'tool results include structuredContent plus text content');
await ok(/ensureModelMayBeAllowed/.test(toolsSource), 'model allow/tier changes require discovered models by default');
await ok(/baton_resync_models/.test(toolsSource), 'source defines model resync/reconcile tool');
await ok(/metadataCoverage/.test(toolsSource), 'validate/status surfaces metadata coverage diagnostics');
const routerSource = await fs.readFile(path.join(root, 'src/services/router.js'), 'utf8');
await ok(/quotaAvailability/.test(routerSource), 'router enforces rolling rate-limit quotas');
await ok(/selectReasoningEffort/.test(routerSource), 'router selects adaptive reasoning effort when supported');
await ok(/role:design_family/.test(routerSource), 'router escalates generic design-family roles to max reasoning effort');
await ok(/spawnHints/.test(routerSource), 'router returns spawnHints with reasoning effort');
await ok(/unavailableModelReason/.test(routerSource), 'router blocks stale or undiscovered allowed models by default');
await ok(/requests\.push/.test(routerSource), 'router records request events for quotas');
await ok(/baton_set_rate_limit/.test(toolsSource), 'source defines conversational rate-limit tool');
await ok(/baton_chat_menu/.test(toolsSource) && /baton_chat_menu_select/.test(toolsSource), 'source defines chat/session menu tools');
const chatMenuSource = await fs.readFile(path.join(root, 'src/services/chat-menu.js'), 'utf8');
await ok(/openChatMenu/.test(chatMenuSource) && /selectChatMenu/.test(chatMenuSource), 'chat/session menu service supports open and select flows');
await ok(/chat-menu-state/.test(chatMenuSource), 'chat/session menu persists per-session state');
await ok(/set_reasoning/.test(chatMenuSource), 'chat/session menu can configure reasoning effort');
await ok(/reasoningEffortMenu/.test(menuSource), 'terminal menu can configure reasoning effort');


const providerScanMap = collectFromConfig({
  models: {
    providers: {
      openai: { models: ['gpt-5-mini', { id: 'gpt-5.1-code', contextWindow: 200000 }] },
      'g4f-ollamaswarm': { models: ['qwen2.5-coder:32b-instruct-q6_K', 'hf.co/BlossomsAI/Qwen:Q4_K_M'] },
      anthropic: { catalog: { 'claude-sonnet-4-6': { contextWindow: 200000 } } }
    }
  },
  agents: { defaults: { model: { primary: 'openai/gpt-5-mini', fallbacks: ['anthropic/claude-sonnet-4-6'] } } }
});
const providerRefs = new Set([...providerScanMap.keys()]);
await ok(providerRefs.has('openai/gpt-5-mini'), 'config scan includes provider array model string');
await ok(providerRefs.has('openai/gpt-5.1-code'), 'config scan includes provider array model object id');
await ok(providerRefs.has('g4f-ollamaswarm/qwen2.5-coder:32b-instruct-q6_K'), 'config scan preserves colon model ids under provider');
await ok(providerRefs.has('g4f-ollamaswarm/hf.co/BlossomsAI/Qwen:Q4_K_M'), 'config scan prefixes provider for model ids containing slashes');
await ok(providerRefs.has('anthropic/claude-sonnet-4-6'), 'config scan includes provider catalog map keys');

const tierDeepseekR1 = suggestTiers('g4f-local/deepseek-r1');
await ok(!tierDeepseekR1.includes('strong_reasoning'), 'deepseek-r1 is not auto-promoted to strong_reasoning');
await ok(!tierDeepseekR1.includes('balanced'), 'deepseek-r1 is not auto-added to balanced');
await ok(!suggestTiers('g4f-local/tiny-7b:free').includes('balanced'), 'tiny/free small models are not auto-added to balanced');
await ok(suggestTiers('provider/current-model', { batonRecency: { legacy: false }, contextWindow: 1000000 }).includes('long_context'), 'batonRecency.legacy=false metadata does not falsely mark a model old');
await ok(suggestTiers('nex-agi/nex-n2-pro:free').includes('balanced'), 'current general models can be suggested for balanced even when free');
await ok(suggestTiers('deepseek/deepseek-coder-v3').includes('code'), 'deepseek-coder is still suggested for code');
await ok(inferReleaseDate('g4f-local/qwen3.7-coder')?.date === '2026-07-01', 'release-date inference recognises current qwen3.7 family');
await ok(enrichReleaseMetadata('g4f-local/qwen3.7-coder', {}).releaseDate === '2026-07-01', 'release-date enrichment populates missing releaseDate');
await ok(enrichReleaseMetadata('x/model', { releaseDate: '2025-02-03' }).releaseDate === '2025-02-03', 'explicit releaseDate is preserved over inferred dates');


const recencyModels = applyRecencyPrioritization([
  { ref: 'legacy/deepseek-r1', provider: 'legacy', metadata: {}, suggestedTiers: ['strong_reasoning','balanced'] },
  { ref: 'new/nemotron-3-ultra', provider: 'new', metadata: {}, suggestedTiers: ['strong_reasoning','balanced'] },
  { ref: 'new/qwen3.7-coder', provider: 'new', metadata: {}, suggestedTiers: ['code','balanced'] },
  { ref: 'mid/qwen2.5', provider: 'mid', metadata: {}, suggestedTiers: ['balanced'] },
  { ref: 'old/llama-3', provider: 'old', metadata: {}, suggestedTiers: ['balanced'] }
], { prioritizeRecentModels: true, modelRecencyPreferredFraction: 0.3 });
const recencyByRef = new Map(recencyModels.map((m) => [m.ref, m]));
await ok(recencyByRef.get('new/nemotron-3-ultra')?.metadata?.batonRecency?.bucket === 'preferred', 'newest 20-30% models are marked preferred');
await ok(['fallback','legacy'].includes(recencyByRef.get('old/llama-3')?.metadata?.batonRecency?.bucket), 'older non-preferred models are marked as fallback/legacy');
await ok(!recencyByRef.get('legacy/deepseek-r1')?.suggestedTiers?.includes('strong_reasoning'), 'legacy models are not auto-promoted after recency pass');
await ok(suggestTiers('visionco/vision-pro', { capabilities: ['vision', 'image'], contextWindow: '128k' }).includes('multimodal'), 'vision metadata populates multimodal tier suggestions');
await ok(suggestTiers('longco/context-king', { contextWindow: '1m' }).includes('long_context'), '1M context metadata populates long_context tier suggestions');
const coverage = modelMetadataCoverage([
  { ref: 'a/model-old', metadata: {} },
  { ref: 'b/model-long', metadata: { contextWindow: 1000000, releaseDate: '2026-01-01' } },
  { ref: 'c/model-vision', metadata: { supportsVision: true, capabilities: ['vision'] } }
]);
await ok(coverage.missingReleaseDate === 2 && coverage.longContextEligible === 1 && coverage.visionOrMultimodal === 1, 'metadata coverage reports release/context/vision gaps');
const capApplied = applyCapabilityTiersToAllowlist({ models: ['b/model-long', 'c/model-vision'] }, { models: [
  { ref: 'b/model-long', provider: 'b', metadata: { contextWindow: 1000000 }, suggestedTiers: ['long_context'] },
  { ref: 'c/model-vision', provider: 'c', metadata: { supportsVision: true }, suggestedTiers: ['multimodal'] }
]}, { autoAssignCapabilityTiers: true, metadataLongContextThreshold: 1000000 });
await ok(capApplied.allowlist.tiers.long_context.models.includes('b/model-long'), 'allowed long-context models are auto-assigned to long_context tier');
await ok(capApplied.allowlist.tiers.multimodal.models.includes('c/model-vision'), 'allowed vision models are auto-assigned to multimodal tier');


const tempState = await fs.mkdtemp(path.join(os.tmpdir(), 'baton-validate-'));
await fs.mkdir(path.join(tempState, 'runtime'), { recursive: true });
await fs.writeFile(path.join(tempState, 'model-registry.json'), JSON.stringify({ version: 2, scannedAt: new Date().toISOString(), models: [
  { ref: 'openai/gpt-5-mini', provider: 'openai', metadata: { supportsReasoningEffort: true, batonRecency: { bucket: 'preferred' } } }
] }, null, 2));
await fs.writeFile(path.join(tempState, 'model-allowlist.json'), JSON.stringify({ version: 2, models: ['openai/gpt-5-mini'], blockedModels: [], blockedProviders: [], tiers: { balanced: { models: ['openai/gpt-5-mini'], fallback: 'strong_reasoning' }, strong_reasoning: { models: ['openai/gpt-5-mini'], fallback: null }, fast: { models: [], fallback: 'balanced' }, code: { models: [], fallback: 'strong_reasoning' }, long_context: { models: [], fallback: 'strong_reasoning' }, creative: { models: [], fallback: 'balanced' }, multimodal: { models: [], fallback: 'strong_reasoning' } }, roles: { planner_orchestrator: { preferredTier: 'strong_reasoning' } } }, null, 2));
const route = await routeModel({ pluginConfig: { stateDir: tempState, validateRegistryOnRoute: false, autoResyncBeforeRoute: false, auditLedger: false } }, { role: 'planner_orchestrator', tier: 'strong_reasoning', lease: false });
await ok(route.ok && route.reasoningEffort?.effort === 'high', 'routeModel returns high reasoning effort for planner on supported model');
await ok(route.spawnHints?.reasoningEffort === 'high', 'routeModel returns spawnHints.reasoningEffort');

process.exit(errors ? 1 : 0);
