# Library

```typescript
import { loadConfig, runAgent } from '@afaik-lab/weigh';

const config = loadConfig({ maxSteps: 10, maxCost: 0.5 });

const { text, usage, durationMs } = await runAgent(config, 'What is in this repo?', {
  onEvent: (event) => {
    if (event.type === 'tool_call') console.error(`→ ${event.name}`);
  },
  signal: AbortSignal.timeout(60_000),
});
```

`usage` is the same accounting a review reports — every model the run used, not just the
main loop, with `cost` (in dollars at API prices, also on a subscription login), `cachedTokens` and
`reasoningTokens` alongside the token counts. It
is `null` when a run ended without a result message, which is what a ceiling does.

`runAgentWithRetry` wraps `runAgent` with exponential backoff on 429/5xx, and only retries
while no tool has executed yet. That guard predates the read-only tool surface, when replaying
a run could repeat a write; what it buys now is not paying twice for reading a repository the
first attempt already read.
