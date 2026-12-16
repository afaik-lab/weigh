# Setup

New to Weigh? [Get started](get-started.md) walks through a first review. This page has the
details behind it.

```bash
npm install -g @afaik-lab/weigh    # or: bun add -g @afaik-lab/weigh
weigh doctor                       # says what is still missing
```

It also installs `wei`, a shorter name for the same command: `wei review --base main` is
`weigh review --base main`. The docs write `weigh` throughout.

To try it without installing, `npx @afaik-lab/weigh doctor` runs it once; it does not put
`weigh` on your PATH.

Installing does not create `~/.weigh`. Weigh creates it the first time it needs it: for
settings (`weigh config set`), sessions, stored reviews and your rulings.

Weigh authenticates with an Anthropic API key:

```bash
export ANTHROPIC_API_KEY=sk-ant-...   # from platform.claude.com
```

The SDK calls Claude through the Claude Code binary, which resolves a login of its own, so on
your own machine a Claude Code login works too. If you are signed in to Claude Code, there is
nothing more to set up. A key wins over the login, so leave `ANTHROPIC_API_KEY` unset to use it.
`claude setup-token` is only for a machine with no login, such as CI: it prints a token to
export as `CLAUDE_CODE_OAUTH_TOKEN`. To keep a key without exporting it in every shell, put it
in `~/.weigh/.env`, which you create yourself (see [`.env.example`](../.env.example)).

The cost Weigh reports is priced at API rates whichever way you log in. With an API key it is
what you are billed; with a subscription it is what the run would have cost, not what you pay.
See [what the cost means](reviewing.md#what-the-cost-means).

> **On redistributing this.** Authenticating with your own subscription for your own work is the
> intended use. Shipping Weigh so *other people* run it against *their* claude.ai subscriptions is
> not: Anthropic requires prior approval for third-party products that offer claude.ai login. The
> published package therefore documents the API key first and treats subscription auth as the
> development path.

## Memory

For long-term memory, pick a backend — see [Memory](memory.md), or
[Self-hosting memory](self-hosting.md) to keep it on your machine. The prompt path remembers its
conversations in it, and a review reads what it holds about the repository — see
[repository context](context.md). The fastest path:

```bash
echo 'MEM0_API_KEY=m0-...' >> ~/.weigh/.env   # hosted Mem0, nothing else to run
```

## Working on Weigh itself

```bash
bun install
bun run dev        # run from source
bun test
bun run build      # emit dist/ — what npm publishes
```

Weigh runs against *other* people's repositories, so it never reads a `.env` from the
directory it is pointed at — including this one. Exporting the variables yourself works
too, and is what CI does.
