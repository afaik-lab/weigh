# nimbus

A headless agent built on [`@openrouter/agent`](https://openrouter.ai/docs/agent-sdk) and Bun. No TUI, no readline — input in, result out. Usable as a CLI, or imported as a library.

## Setup

```bash
bun install
cp .env.example .env   # add your key from https://openrouter.ai/settings/keys
export OPENROUTER_API_KEY=sk-or-v1-...
```

## CLI

```bash
nimbus "What's in this repo?"                 # positional prompt
nimbus --prompt "List every TODO"             # flag
echo "Summarize README.md" | nimbus           # piped stdin
nimbus --json "Find dead code" | jq .         # NDJSON event stream
nimbus --quiet "Fix the lint errors" && echo ok   # exit code only
nimbus -m openai/gpt-5 --max-cost 0.25 -p "Review src/agent.ts"
nimbus --resume .sessions/<file>.jsonl -p "And the tests?"
```

Run it in-place with `bun run src/cli.ts …` if you'd rather not use the linked binary.

| Exit code | Meaning |
|---|---|
| 0 | Success |
| 1 | Agent, API, or usage error |

## Library

```typescript
import { loadConfig, runAgent } from 'nimbus';

const config = loadConfig({ maxSteps: 10, maxCost: 0.5 });

const { text, usage, durationMs } = await runAgent(config, 'What is in this repo?', {
  onEvent: (event) => {
    if (event.type === 'tool_call') console.error(`→ ${event.name}`);
  },
  signal: AbortSignal.timeout(60_000),
});
```

`runAgentWithRetry` wraps `runAgent` with exponential backoff on 429/5xx — but only retries while no tool has executed yet, so a mutating run is never replayed.

## Configuration

Resolution order, last wins: defaults → `agent.config.json` → environment → explicit overrides.

| Env var | Default |
|---|---|
| `OPENROUTER_API_KEY` | *(required)* |
| `AGENT_MODEL` | `anthropic/claude-sonnet-4.6` |
| `AGENT_MAX_STEPS` | `20` |
| `AGENT_MAX_COST` | `1.0` |

## Layout

```
src/
  cli.ts        CLI entry point (shebang + bin target)
  index.ts      library entry point
  agent.ts      core runner — streaming, events, retry
  config.ts     config resolution
  session.ts    JSONL conversation log
  tools/        file_read, file_write, file_edit, glob, grep,
                list_dir, shell, custom template, + server tools
test/
  agent.test.ts
```

Tools live in `src/tools/`. Copy `custom.ts`, rename it, and register it in `src/tools/index.ts` — that array is the agent's entire capability surface. Web search, web fetch, and datetime are OpenRouter **server tools**: declared in the same array, executed server-side, no client implementation.

Sessions are appended to `.sessions/*.jsonl` (one JSON entry per line). Disable per-run with `--no-session`.

## Development

```bash
bun test           # 18 tests
bun run build      # tsc --noEmit
bun --watch src/cli.ts "prompt"
```

To rename the agent, update `name` and `bin` in `package.json`, then `bun unlink && bun link`.
