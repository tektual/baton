import { getRuntimeConfig, newId, nowIso } from './state.js';

export async function planTask(api, args = {}) {
  const cfg = await getRuntimeConfig(api);
  const objective = String(args.objective || args.task || '').trim();
  const mode = args.mode || cfg.defaultMode || 'standard';
  const risk = args.risk || inferRisk(objective, args);
  const workloadClass = args.workloadClass || inferWorkload(objective);
  const planType = args.planType || choosePlanType(objective, risk, workloadClass, mode);
  const roles = chooseRoles(workloadClass, objective, planType, risk, mode);
  const validationGates = chooseValidation(risk, workloadClass, mode);
  const rateLimitStrategy = chooseRateStrategy(planType, mode, roles);
  const tasks = buildTasks(roles, planType, { objective, risk, workloadClass, mode });
  return {
    ok: true,
    runId: newId('run'),
    createdAt: nowIso(),
    objective,
    mode,
    risk,
    workloadClass,
    planType,
    summary: summarizePlan(planType, roles, risk),
    roles,
    tasks,
    validationGates,
    rateLimitStrategy,
    finalOutputShape: args.finalOutputShape || finalShape(workloadClass),
    spawnPolicy: cfg.alwaysSpawn ? 'always_spawn' : 'on_demand',
    modelSelection: {
      status: args.selectModels ? 'deferred_to_baton_route_model' : 'deferred_to_baton_route_model',
      instruction: 'Planning does not select models. Call baton_route_model for each role/task before spawning subagents.'
    },
    instructions: compactInstructions(planType, validationGates)
  };
}

function inferWorkload(text) {
  const s = text.toLowerCase();
  if (/code|bug|repo|script|docker|compose|api|database|typescript|javascript|python|fix|implement|pull request|lint|test/.test(s)) return 'code';
  if (/research|find|latest|sources|compare|investigate|audit|review|literature|market map|competitor/.test(s)) return 'research';
  if (/social|tweet|x post|instagram|tiktok|linkedin|facebook|campaign|caption|community|content calendar/.test(s)) return 'social_content';
  if (/email|newsletter|lifecycle|marketing|copy|landing page|ad\b|ads|seo|funnel|sales page|launch/.test(s)) return 'marketing_content';
  if (/customer|support|ticket|reply to|respond to|complaint|refund|helpdesk/.test(s)) return 'support';
  if (/product|roadmap|prd|user story|feature spec|requirements|prioritise|prioritize/.test(s)) return 'product';
  if (/browser|website|click|form|agentic|automate|workflow|integration|zapier|api action/.test(s)) return 'agentic_operation';
  if (/data|csv|spreadsheet|dashboard|analysis|metric|sql|report|kpi|bi\b/.test(s)) return 'data_analysis';
  if (/teach|lesson|curriculum|quiz|worksheet|tutor|study guide|training/.test(s)) return 'education';
  if (/video|podcast|shorts|reel|thumbnail|script|storyboard|voiceover/.test(s)) return 'media_production';
  if (/medical|legal|financial|diagnosis|treatment|law|tax|investment|contract|policy/.test(s)) return 'high_stakes';
  if (/write|draft|edit|rewrite|blog|article|story|proposal|speech|document/.test(s)) return 'writing';
  return 'general';
}

function inferRisk(text, args) {
  const s = text.toLowerCase();
  if (args.highRisk || /delete|deploy|send|publish|payment|production|credential|secret|medical|legal|financial|diagnosis|treatment|contract|tax|investment/.test(s)) return 'high';
  if (/web|research|code|config|customer|public|social|email|browser|automation|external|rate limit/.test(s)) return 'medium';
  return 'low';
}

function choosePlanType(text, risk, workload, mode) {
  const words = text.split(/\s+/).filter(Boolean).length;
  if (risk === 'high' || ['research', 'code', 'agentic_operation', 'high_stakes', 'data_analysis', 'marketing_content', 'product'].includes(workload)) return 'dag';
  if (mode === 'quick' && words < 30) return 'micro';
  if (words < 18 && risk === 'low') return 'micro';
  return 'single_worker';
}

function chooseRoles(workload, objective, planType, risk, mode) {
  const map = {
    code: ['coder', 'validator'],
    research: ['researcher', 'analyst', 'synthesiser'],
    social_content: ['social_media_manager', 'brand_safety_reviewer', 'editor'],
    marketing_content: ['growth_marketer', 'writer', 'brand_safety_reviewer'],
    support: ['customer_support_agent', 'compliance_reviewer', 'editor'],
    product: ['product_manager', 'ux_researcher', 'analyst'],
    agentic_operation: ['ai_agent', 'security_reviewer', 'validator'],
    data_analysis: ['data_analyst', 'validator', 'synthesiser'],
    education: ['tutor', 'instructional_designer', 'editor'],
    media_production: ['video_producer', 'writer', 'brand_safety_reviewer'],
    high_stakes: ['researcher', 'analyst', 'validator'],
    writing: ['writer', 'editor'],
    general: ['worker']
  };
  let roles = map[workload] || ['worker'];
  if (planType === 'micro') roles = [roles[0]];
  if (mode === 'cheap' || mode === 'rate-safe') roles = collapseRoles(roles);
  if (risk === 'high' && !roles.includes('validator') && !roles.includes('compliance_reviewer') && !roles.includes('security_reviewer')) roles.push('validator');
  return roles;
}

function collapseRoles(roles) {
  if (roles.includes('researcher') && roles.includes('analyst')) return ['research_analyst', ...(roles.includes('validator') ? ['validator'] : [])];
  if (roles.includes('social_media_manager')) return ['social_media_lead'];
  if (roles.includes('growth_marketer') && roles.includes('writer')) return ['growth_copy_lead', ...(roles.includes('brand_safety_reviewer') ? ['brand_safety_reviewer'] : [])];
  if (roles.includes('writer') && roles.includes('editor')) return ['writer_editor'];
  if (roles.includes('data_analyst')) return ['data_analyst', ...(roles.includes('validator') ? ['validator'] : [])];
  return roles.slice(0, Math.min(2, roles.length));
}

function chooseValidation(risk, workload, mode) {
  const gates = [];
  if (risk !== 'low') gates.push('schema_check');
  if (['research', 'high_stakes'].includes(workload)) gates.push('source_check');
  if (workload === 'code') gates.push('test_or_static_check');
  if (['social_content', 'marketing_content', 'media_production'].includes(workload)) gates.push('brand_safety_check');
  if (['support', 'product'].includes(workload)) gates.push('policy_or_requirements_check');
  if (['agentic_operation', 'code'].includes(workload) || risk === 'high') gates.push('dangerous_action_gate');
  if (mode === 'high-confidence' || mode === 'careful') gates.push('independent_validator');
  return [...new Set(gates)];
}

function chooseRateStrategy(planType, mode, roles) {
  if (mode === 'rate-safe' || mode === 'cheap') return 'collapse_roles';
  if (planType === 'dag' && roles.length > 2) return 'spread_providers';
  if (planType === 'micro') return 'serialize';
  return 'parallel';
}

function buildTasks(roles, planType, ctx) {
  return roles.map((role, i) => ({
    id: `${i + 1}_${role}`,
    role,
    taskName: isReviewer(role) ? `validate_${ctx.workloadClass}` : `execute_${ctx.workloadClass}`,
    dependsOn: i === 0 || planType !== 'dag' ? [] : [roles[0] ? `1_${roles[0]}` : ''],
    contextMode: needsFork(ctx.workloadClass) ? 'fork' : 'isolated',
    acceptanceCriteria: acceptanceFor(role, ctx),
    outputSchema: isReviewer(role) ? 'verdict_bundle' : 'work_bundle'
  }));
}

function isReviewer(role) { return role === 'validator' || role.endsWith('reviewer'); }
function needsFork(workload) { return ['code', 'agentic_operation', 'data_analysis'].includes(workload); }

function acceptanceFor(role, ctx) {
  if (isReviewer(role)) return ['Check correctness, safety, and completion against the objective.', 'Return pass/fail with concise reasons and required fixes.'];
  return ['Complete only the assigned role work.', 'Return concise evidence, result, assumptions, and blockers.'];
}

function finalShape(workload) {
  if (workload.includes('content') || workload === 'writing' || workload === 'media_production') return 'ready_to_use_draft_plus_notes';
  if (workload === 'code') return 'patch_summary_tests_and_next_steps';
  if (workload === 'research' || workload === 'high_stakes') return 'cited_findings_with_uncertainty';
  if (workload === 'data_analysis') return 'findings_table_chart_notes';
  return 'concise_answer';
}

function summarizePlan(planType, roles, risk) { return `${planType} plan with ${roles.join(', ')}; risk=${risk}.`; }
function compactInstructions(planType, gates) {
  const gateText = gates.length ? ` Apply gates: ${gates.join(', ')}.` : '';
  return planType === 'micro'
    ? `Spawn one compact worker. Return final result directly after worker result.${gateText}`
    : `Spawn workers according to dependencies. Keep outputs compact.${gateText}`;
}
