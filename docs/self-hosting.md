# Self-hosting memory

The `oss` memory backend keeps everything on your machine: vectors in a Qdrant you run, and
embeddings from a local Ollama. It is the default when `MEM0_API_KEY` is not set. To use hosted
Mem0 instead, see [Memory](memory.md#backends).

## Start it

You need Docker. Weigh prints the Compose file and Docker runs it:

```bash
weigh memory compose | docker compose -f - up -d   # Qdrant, Ollama, and nomic-embed-text
weigh doctor                                       # qdrant and ollama should both say ok
```

The file names its project `weigh`, so the services and their volumes (`weigh_qdrant-data`,
`weigh_ollama-models`) are the same whichever directory you run it from. It also means you
don't need the file again to manage them; Docker finds them by the project name:

```bash
docker compose -p weigh ps             # what is running
docker compose -p weigh logs ollama    # one service's logs
docker compose -p weigh down           # stop and remove the containers; the data stays
```

`docker compose -p weigh down -v` also deletes the volumes, and with them every memory and claim
Weigh holds. To read or change the file first, save it:

```bash
weigh memory compose > compose.yml
docker compose -f compose.yml up -d
```

The images are pinned to the versions Weigh is tested with. In a checkout of this repository,
plain `docker compose up -d` uses the same file.

That is enough for reviews, [repository context](context.md) and
[rulings](answering.md). Nothing in them leaves your machine.

It takes about 5 GB of disk, almost all of it the Ollama image:

| Piece | Disk | Notes |
|---|---|---|
| `qdrant/qdrant` | 74 MB | vectors, persisted in the `qdrant-data` volume |
| `ollama/ollama` | 2.8 GB (arm64) | mostly bundled GPU runtimes |
| `nomic-embed-text` | 274 MB | 768 dims, 8k context |

Docker on macOS cannot reach the Metal GPU, so the container runs on the CPU. For embeddings
that is fine: each one is a single pass over a 137M-parameter model. To use the native Ollama
app instead (smaller, and on the GPU), run `ollama pull nomic-embed-text`, skip the container
with `weigh memory compose | docker compose -f - up -d qdrant`, and point Weigh at it with
`OLLAMA_URL=http://localhost:11434`.

## Which keys you need

None, for the setup above. Two optional keys each turn on one thing:

| Key | Needed for | Without it |
|---|---|---|
| `OPENROUTER_API_KEY` | Remembering facts from [questions you ask](asking.md) with `weigh ask`, which is off by default | With capture turned on, those runs warn `memory capture failed` and carry on. Recall still works |
| `OPENAI_API_KEY` | Embeddings from OpenAI instead of Ollama (`WEIGH_EMBEDDER=openai`) | Ollama makes the embeddings |

Neither key is used to call Claude, which always goes through your Anthropic key or Claude Code
login.

**OpenRouter.** Capture is off by default. Turned on, after each `weigh ask` run Mem0 asks a model
which facts in the exchange are worth keeping, and on this backend that call goes to OpenRouter,
using `openai/gpt-4o-mini` by default (`WEIGH_EXTRACTION_MODEL` changes it). It is then the one
thing on this backend that sends text off your machine: the question and the answer. Reviews
never make this call, and neither do `weigh context add`, `weigh answer` or
`weigh corrections promote`, because they write claims exactly as given. To turn it on:

```bash
weigh config set memory.autoCapture true      # or WEIGH_MEMORY_CAPTURE=1
export OPENROUTER_API_KEY=sk-or-v1-...
```

`weigh doctor` warns when capture is on and the key is missing.

**OpenAI.** Only for embeddings, and only when you ask for it:

```bash
export WEIGH_EMBEDDER=openai OPENAI_API_KEY=sk-...
```

The text of every memory and claim is then sent to OpenAI to be embedded.

## Changing the embedding model

Each provider brings its own model and dimensions: `nomic-embed-text` with 768 for Ollama,
`text-embedding-3-small` with 1536 for OpenAI. `WEIGH_EMBEDDING_MODEL` and
`WEIGH_EMBEDDING_DIMS` override them. **The dimensions must match the model.**

Qdrant fixes the vector size when it creates a collection, so switching to a model with other
dimensions means a new collection, not a config change. Point Weigh at a new one with
`WEIGH_QDRANT_COLLECTION` (default `weigh`), or drop the old one. What the old collection held
stays there; it is not carried across.

## Settings

| Variable | Default |
|---|---|
| `QDRANT_URL` | `http://localhost:6333` |
| `QDRANT_API_KEY` | none; set it for a Qdrant that needs one |
| `WEIGH_QDRANT_COLLECTION` | `weigh` |
| `OLLAMA_URL` | `http://localhost:11434` |
| `WEIGH_EMBEDDER` | `ollama`, or `openai` |
| `WEIGH_EMBEDDING_MODEL` | `nomic-embed-text` (Ollama), `text-embedding-3-small` (OpenAI) |
| `WEIGH_EMBEDDING_DIMS` | `768` (Ollama), `1536` (OpenAI) |
| `WEIGH_EXTRACTION_MODEL` | `openai/gpt-4o-mini`, through OpenRouter |
| `OPENROUTER_API_KEY` | none |
| `OPENAI_API_KEY` | none |

Each one also has a key in `weigh config`; `weigh config list` shows them all and where each
value came from. The rest of the settings are in [Configuration](configuration.md).
