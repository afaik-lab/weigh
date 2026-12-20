# Get started

From installing Weigh to answering its first finding. You need Node 22 or later, git, and a
repository with a branch to review.

## 1. Install

```bash
npm install -g @afaik-lab/weigh
```

This puts two commands on your PATH: `weigh`, and `wei`, a shorter name for the same one.

## 2. Sign in

Weigh calls Claude with an Anthropic API key, which you create at
[platform.claude.com](https://platform.claude.com):

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

To keep the key without exporting it in every shell, put it in `~/.weigh/.env`:

```bash
mkdir -p ~/.weigh
echo 'ANTHROPIC_API_KEY=sk-ant-...' >> ~/.weigh/.env
```

Already signed in to Claude Code on this machine? For your own work, Weigh can use that login
instead, and you can skip the key. [Setup](setup.md) explains both.

## 3. Check

```bash
weigh doctor
```

Each line is a check, marked ✓, ! or ✗, with a fix for anything that is not ✓. The one that
matters now is `auth`, which must be ✓.

On a fresh install, `qdrant` and `ollama` show ✗. They are memory, and memory is optional:
reviews and rulings work without it. Either set it up now (step 6), or turn it off until you do:

```bash
echo 'WEIGH_MEMORY=0' >> ~/.weigh/.env
```

## 4. Review a branch

From inside the repository, on the branch you want reviewed:

```bash
weigh review --base main
```

`--base` is the branch to compare against. Leave it out and Weigh uses the repository's default
branch. The review reads the files the branch changed and the code around them, and prints a
verdict, `APPROVE`, `NEEDS WORK` or `BLOCK`, then the findings, numbered. It is read-only: it
never edits a file or runs a command.

To see the size of the job first, without calling a model:

```bash
weigh review --base main --dry-run
```

A run stops at $5 by default (`--max-cost`). The cost is shown at API prices, so on a Claude
subscription it is what the run would have cost, not what you pay.

## 5. Answer a finding

Rule on a finding by its number, in plain words, with your reason:

```bash
weigh answer "#3 is intentional, we validate at the edge src/api/dto.ts:12"
```

Quote the message: a shell reads an unquoted `#3` as the start of a comment. No model is called.

There are five rulings: `incorrect`, `intentional`, `wont-fix`, `out-of-scope` and `confirmed`.
`wont-fix` and `out-of-scope` stop the finding being reported on this branch. With memory on,
the reason you give for `intentional` or `incorrect` becomes a fact about the repository that
the next review is told before it starts. [Answering a review](answering.md) has each one.

To share your rulings, `weigh corrections export` writes them to a file. It sends nothing: read
the file, then send it if you want to. [Sharing your rulings](answering.md#sharing-your-rulings)
says what is in it.

## 6. Turn on memory (optional)

Memory is what lets Weigh learn a repository. Pick one of the two:

```bash
echo 'MEM0_API_KEY=m0-...' >> ~/.weigh/.env        # hosted Mem0: one key, nothing to run
weigh memory compose | docker compose -f - up -d   # self-hosted in Docker: no key
```

If you added `WEIGH_MEMORY=0` in step 3, remove it. Run `weigh doctor` again, then
`weigh corrections promote` to teach memory the rulings you made before it was on.
[Memory](memory.md) and [Self-hosting memory](self-hosting.md) have the details.

## Next

- Fix something and review the branch again: the next review picks up where the last one
  stopped. See [Stored reviews](stored-reviews.md).
- Tell Weigh how the repository works before it reviews: [Repository context](context.md).
- Use it from Claude Code: [Driving it from Claude Code](claude-code.md).
- Choose the model, the effort and the ceilings: [Reviewing a branch](reviewing.md) and
  [Configuration](configuration.md).
