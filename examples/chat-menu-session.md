# Chat/session Baton menu examples

User:

```text
Open Baton menu in this chat.
```

Agent tool call:

```json
{"agentId":"main","sessionId":"current-session"}
```

Then display the returned `message`. When the user replies:

```text
6
```

Call:

```json
{"agentId":"main","sessionId":"current-session","selection":"6"}
```

For quota setup, the menu may ask for values. The user can reply:

```text
provider openai minute=20 hour=500 day=5000
```

or:

```text
model anthropic/claude-sonnet minute=8 hour=160 day=1600
```
