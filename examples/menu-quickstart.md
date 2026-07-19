# Baton menu quickstart

```bash
cd baton-plugin-v2
npm run menu -- --config ./openclaw.json
```

Recommended first run:

1. Choose `Setup wizard`.
2. Scan live models if OpenClaw is available.
3. Select the models Baton may use.
4. Accept suggested tiers.
5. Set `rate-safe` mode if multiple main agents will run concurrently.
6. Configure provider quotas, for example OpenAI 20/minute and Anthropic 10/minute.
7. Open `Status and validation` and fix any issues.
