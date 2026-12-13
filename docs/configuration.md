# Configuration

Four layers, last wins:

```
defaults  <  <repo>/.weigh.json  <  ~/.weigh/config.json  <  environment   ( --flags override, explicitly )
```

`~/.weigh/.env` is not a fifth layer — it is how you persist environment variables
locally, so a value already exported wins over it and CI needs no such file at all.

Apart from `.weigh.json` ([below](#a-shared-config-for-the-repository)), nothing in the
repository under review takes part. Its `.claude/` settings, `CLAUDE.md` and hooks are not
loaded, and its `.env` is not read: node does not auto-load one, which is the main
reason the published artifact targets node rather than bun. Running from source with `bun`
would read it, so the `dev` and `start` scripts pass `--env-file=/dev/null`.

```
weigh config list     every setting, its value, and which layer set it
weigh config path     where config, credentials, sessions and cache live — and the shared file
weigh doctor          checks credentials, Qdrant, Ollama, gh and git, with fixes
```

| Env var | Default |
|---|---|
| `ANTHROPIC_API_KEY` | *(optional — falls back to the Claude Code login)* |
| `WEIGH_MODEL` | `claude-sonnet-5` |
| `WEIGH_MAX_STEPS` | `60` |
| `WEIGH_MAX_COST` | `5.0` — dollars at API prices, a ceiling on a subscription login too ([what the cost means](reviewing.md#what-the-cost-means)) |
| `WEIGH_EFFORT` | `high` — `low`, `medium`, `high`, `xhigh`, `max` |
| `WEIGH_COVERAGE_FLOOR` | `0.6` — share of readable changed files a review must open; `0` disables |
| `WEIGH_CONFIDENCE_FLOOR` | `0` — confidence a finding needs to be reported; what falls below is shown as suppressed |
| `WEIGH_REREVIEW_CONFIDENCE_FLOOR` | `0.8` (`--rereview-confidence-floor`) — confidence a *new* finding needs when a commit is re-reviewed for rulings made since; new `low` and `nit` findings are held back whatever their confidence |
| `WEIGH_KNOWLEDGE` | `1` — set `0` to review without what is remembered about the repository |
| `WEIGH_KNOWLEDGE_THRESHOLD` | `0.45` — relevance a claim needs to be recalled by similarity |
| `WEIGH_KNOWLEDGE_PER_FILE` | `3` — claims pulled per changed file |
| `WEIGH_KNOWLEDGE_FILES` | `12` — changed files queried, code before prose, biggest change first |
| `WEIGH_KNOWLEDGE_REPO_CAP` | `10` — similarity hits kept for the repository |
| `WEIGH_KNOWLEDGE_USER_CAP` | `5` — claims listed from user scope |
| `WEIGH_KNOWLEDGE_SCAN` | `200` — repository claims read to find house rules and glob matches |
| `WEIGH_KNOWLEDGE_BUDGET` | `8000` — characters of claims to inline |
| `WEIGH_KNOWLEDGE_SIMILAR` | `0.75` — similarity at which `context add --if-new` holds a claim back as a likely duplicate; `1` checks exact repeats only |
| `WEIGH_CONTINUATION` | `1` — set `0` to review every run fresh, carrying no findings from the last one |
| `WEIGH_REFUTE` | `0` — set `1` to put every review's findings to a refute pass; `--no-refute` skips it for one run |
| `WEIGH_SESSIONS` | `1` — set `0` to stop writing transcripts |
| `WEIGH_SESSION_DIR` | `~/.weigh/sessions` |
| `WEIGH_SESSION_RETENTION` | `0` — keep every transcript |
| `WEIGH_MEMORY` | `1` — set `0` to disable memory |
| `WEIGH_MEMORY_BACKEND` | auto (`platform` when `MEM0_API_KEY` is set, else `oss`) |
| `MEM0_API_KEY` | *(hosted backend)* |
| `WEIGH_USER_ID` | `$USER` |
| `WEIGH_AGENT_ID` | `weigh` |
| `WEIGH_MEMORY_TOP_K` | `8` |
| `QDRANT_URL` | `http://localhost:6333` *(oss backend)* |
| `OPENAI_API_KEY` | *(oss backend — only with `WEIGH_EMBEDDER=openai`; see [self-hosting](self-hosting.md#which-keys-you-need))* |
| `OPENROUTER_API_KEY` | *(oss backend — only to remember facts from `weigh ask` runs; see [self-hosting](self-hosting.md#which-keys-you-need))* |
| `GH_TOKEN` | *(falls back to the `gh` CLI keyring)* |
| `LINEAR_API_KEY` | *(spec assessment is skipped without it)* |
| `WEIGH_HOME` | `~/.weigh` — config, credentials, sessions, stored reviews |
| `WEIGH_CACHE_DIR` | `~/.weigh/cache` — worktrees, clones, model catalogue; safe to delete |

## A shared config for the repository

`.weigh.json` at a repository's root is the team's recommendation, committed beside the
code. It takes the same keys as `~/.weigh/config.json`:

```json
{
  "refute": true,
  "confidenceFloor": 0.5,
  "effort": "high"
}
```

It is the lowest layer above the defaults, so each developer's own file, environment and
flags still win. It is read from the checkout being reviewed (`--repo`, or the working
directory), so on a branch it is that branch's copy. That is fine for a developer reviewing
their own work with their own quota. CI should bring its own settings as environment
variables or flags, which outrank the file.

It may set only what a team would recommend for a repository: `model`, `effort`,
`maxCost`, `maxSteps`, `refute`, `continuation`, `confidenceFloor`, `rereviewConfidenceFloor`,
`coverageFloor` and the
`knowledge.*` settings. Any other key is refused with a warning, and the rest of the file
still applies. That keeps out secrets; settings that belong to one machine or person, such
as `sessionDir` or `memory.userId`, which would record everyone's rulings under one name;
the memory endpoints and `memory.oss.overrides`, since a branch that sets them chooses where
your Mem0 or Qdrant key is sent and what comes back into the review as claims; and
`systemPrompt`, the instructions `weigh ask` obeys. `weigh config list` marks what the
file set as `repo`, and `weigh config path` shows where it was looked for.
