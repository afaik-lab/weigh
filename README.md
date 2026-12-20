# Weigh

[![CI](https://github.com/afaik-lab/weigh/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/afaik-lab/weigh/actions/workflows/test.yml)
[![npm](https://img.shields.io/npm/v/@afaik-lab/weigh)](https://www.npmjs.com/package/@afaik-lab/weigh)
[![node](https://img.shields.io/node/v/@afaik-lab/weigh)](https://nodejs.org)
[![license](https://img.shields.io/npm/l/@afaik-lab/weigh)](LICENSE)
[![OpenSSF Scorecard](https://api.scorecard.dev/projects/github.com/afaik-lab/weigh/badge)](https://scorecard.dev/viewer/?uri=github.com/afaik-lab/weigh)

A code review agent built on the [Claude Agent SDK](https://code.claude.com/docs/en/agent-sdk).
Point it at a branch and it judges the change against the surrounding code. Tell it which
findings were wrong and why, and later reviews know: with [memory](#memory) on, it learns each
repository it reviews. Memory is optional, and Weigh runs fine without it.

**It is read-only by construction.** `Write`, `Edit`, `Bash`, `Task`, `WebFetch` and `WebSearch`
are withheld from the request rather than denied at call time, so the model never sees a tool it
could be talked into using. Weigh reads, greps and globs. It proposes patches; it never applies
one, runs anything, or reaches the network.

## Install

```bash
npm install -g @afaik-lab/weigh       # node 22 or later
export ANTHROPIC_API_KEY=sk-ant-...   # from platform.claude.com
weigh doctor                          # says what is still missing
```

It also installs `wei`, a shorter name for the same command.

[Get started](docs/get-started.md) walks through a first review, from here to answering its
first finding. [Setup](docs/setup.md) covers a Claude Code login, keeping the key in
`~/.weigh/.env`, and turning on memory.

## Review a branch

```bash
weigh review --base main
```

Each finding is numbered. Rule on one in plain words, with your reason:

```bash
weigh answer "#3 is intentional, we validate at the edge src/api/dto.ts:12"
```

No model is called. The ruling is stored against the finding, and with memory on, the reason
becomes a fact about the repository that every later review is told before it reads the change.
Rule a finding `wont-fix` or `out-of-scope` and it stops being reported on this branch.
[Answering a review](docs/answering.md) has all five rulings.

```bash
weigh show --json | jq '.findings[].title'   # read the last review back, no re-run
weigh ask "Where is the retry logic?"        # ask a question instead of reviewing
weigh corrections export                     # your rulings, in a file you can share; sends nothing
weigh --help                                 # every command; weigh <command> --help for one
```

## Memory

Memory is what lets Weigh learn a repository. With it on, a review is told what is already
known about the code it is reading: conventions, invariants, and the reasons behind your past
rulings. Without it, each review starts from the change and the code around it.

Weigh runs fine without memory. Reviews, stored reviews and rulings all work, and rulings are
kept on disk either way, so `wont-fix` and `out-of-scope` still stop a finding being reported.
With no backend running, Weigh warns and carries on; `WEIGH_MEMORY=0` turns memory off
and the warning with it. Turn memory on later and `weigh corrections promote` teaches it
everything you ruled before.

There are two ways to have it: hosted Mem0, with one key (`MEM0_API_KEY`), or
[self-hosted](docs/self-hosting.md), with Qdrant and Ollama in Docker and no key at all. See
[Memory](docs/memory.md) and [Repository context](docs/context.md).

## In Claude Code

```bash
claude plugin marketplace add afaik-lab/weigh
claude plugin install weigh@afaik-lab
```

Then ask Claude for a Weigh review of the branch, and answer its findings in the chat. The
plugin also primes a repository with what a review should know (`/weigh:prime`) and adds one
fact at a time (`/weigh:claim`). It drives the CLI, so install that too.

This covers Claude Code in the terminal and in the desktop app's Code tab. The desktop app's
Chat and Cowork cannot run the Weigh CLI, so the plugin does not work there
([why](docs/claude-code.md#where-it-runs)).

To update, upgrade the CLI first, then the plugin
([details](docs/claude-code.md#updating)):

```bash
npm install -g @afaik-lab/weigh@latest
claude plugin update weigh@afaik-lab
```

## Documentation

- [Get started](docs/get-started.md): install, sign in, a first review and a first ruling
- [Setup](docs/setup.md): install, credentials, memory
- [Reviewing a branch](docs/reviewing.md): models, effort, cost ceilings, the coverage and
  confidence floors, and a second pass that tries to refute the findings
- [Stored reviews](docs/stored-reviews.md): reading a review back, and what a second review of
  the same branch carries over
- [Answering a review](docs/answering.md): the five rulings, and what each one teaches
- [Repository context](docs/context.md): the claims a review is told, and keeping them current
- [Driving it from Claude Code](docs/claude-code.md): the plugin's skills and settings
- [Asking a question](docs/asking.md): the prompt mode, and its sessions
- [Memory](docs/memory.md): what is remembered, and hosted Mem0 or self-hosted
- [Self-hosting memory](docs/self-hosting.md): Qdrant and Ollama in Docker, and which keys you need
- [Configuration](docs/configuration.md): every setting, and a shared `.weigh.json` per repository
- [Library](docs/library.md): using Weigh from TypeScript
- [Layout](docs/layout.md): where everything lives in the source

## License

[MPL-2.0](LICENSE). Changes to the source files stay open; you can use the package in closed
software. See [CONTRIBUTING.md](CONTRIBUTING.md) to contribute, [SECURITY.md](SECURITY.md) to
report a vulnerability, and [TRADEMARKS.md](TRADEMARKS.md) for the use of the name.
