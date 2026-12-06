# Memory

A `weigh ask` run remembers across sessions. Before it, the most relevant memories for the current
user are searched and injected into the system prompt. After it, if capture is on (it is off by
default; `WEIGH_MEMORY_CAPTURE=1`), the exchange is handed to [Mem0](https://mem0.ai), which
extracts whatever durable facts it contains. Both happen around the run; the model is not given
tools to search or write memory itself.

**`weigh review` reads the store and writes nothing to it.** Neither half above happens around
a review: there is no exchange to extract durable facts from, because a review is not a
conversation. What it reads is the typed half — the claims under
[repository context](context.md), through this same backend and these same scopes. What
a review learns is written by `weigh answer`, from what you rule.

Memories are keyed on three axes:

| Axis | What it is | Why |
|---|---|---|
| `userId` | who the agent works for (default `$USER`) | the long-term axis — crosses every session |
| `agentId` | which agent wrote it (default `weigh`) | several agents can share a user without bleeding into each other |
| `runId` | what the memory is *about* — a scope id (`repo:<repo>`, `local:<repo>@<branch>`), or a `~/.weigh/sessions/*.jsonl` filename on a prompt | a convention learned in one repository is not recalled in another |

Every read is filtered by the scope it is given, `runId` included, and so is every delete. A
caller that wants everything known about a user asks at user scope rather than passing a scope
it hopes will be ignored.

Memory never takes a run down. A backend that is unreachable or unconfigured warns once on
stderr and the agent carries on without it.

```bash
weigh memory status                      # backend, identity, settings
weigh memory list --limit 20             # everything remembered about you
weigh memory list --session <id>         # just what one session produced
weigh memory search "deploy preferences"
weigh memory clear --session <id> --yes  # --yes is required; this is irreversible
weigh ask --no-memory "one-off question" # skip recall and capture for a run
weigh ask --user alice "..."             # act for a different identity
```

## Backends

Both implement the same `MemoryStore` interface, so nothing above changes when you switch.
The backend is auto-detected — hosted when `MEM0_API_KEY` is set, self-hosted otherwise — and
`WEIGH_MEMORY_BACKEND` or `--memory-backend` overrides that.

**`platform` — hosted Mem0.** One key, no infrastructure. Conversation content is sent to
api.mem0.ai for extraction and storage.

```bash
export MEM0_API_KEY=m0-...      # https://app.mem0.ai
```

**`oss` — self-hosted.** Vectors in a Qdrant you run, embeddings from a local Ollama, and no
key needed. `weigh memory compose | docker compose -f - up -d` starts both. [Self-hosting memory](self-hosting.md) has the
setup, and says when the optional OpenRouter and OpenAI keys come in.

> **Bun notes.** Three dependency quirks are worked around here, each of which fails quietly
> rather than loudly:
>
> - mem0's default `memory` vector store and `sqlite` history store both load `better-sqlite3`,
>   a native module Bun cannot open — hence Qdrant plus an in-process history store.
> - `@qdrant/js-client-rest` is pinned to exactly `1.18.0`. 1.19 dropped the `.search()` method
>   mem0 calls, which breaks recall while leaving writes working.
> - A transitive dependency calls dotenv's `config()` at import time, and dotenv 17 prints a
>   banner to **stdout**, corrupting `--json` output. `src/quiet.ts` sets `DOTENV_CONFIG_QUIET`
>   before those modules load; import it first if you embed the library rather than the CLI.
