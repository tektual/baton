import { registerBatonTools } from './tools/baton-tools.js';
import { getConfig } from './services/state.js';

const plugin = {
  id: 'baton',
  name: 'Baton',
  description: 'Planner-first sub-agent orchestration, model routing, provider rate-limit coordination, and conversational Baton model management.',
  version: '2.12.3',

  register(api) {
    const cfg = getConfig(api);
    if (cfg.enabled) registerBatonTools(api);

    // Optional low-risk hook telemetry. Disabled by default so Baton does not mutate prompts or model resolution invisibly.
    if (cfg.enableHooks && typeof api.registerHook === 'function') {
      api.registerHook('before_model_resolve', async (event) => {
        api.logger?.debug?.('Baton observed model resolution', {
          provider: event?.provider,
          model: event?.model,
          agent: event?.agentId
        });
        return event;
      });
    }
    api.logger?.info?.('Baton plugin registered');
  },

  activate(api) {
    api.logger?.info?.('Baton plugin activated');
  }
};

export default plugin;
