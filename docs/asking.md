# Asking a question

`weigh ask` runs the same read-only reviewer against the same repository, asked a question
rather than handed a diff:

```bash
weigh ask "Where is the diff budget enforced?"   # positional question
weigh ask --prompt "List every TODO"             # flag
weigh ask --json "Find dead code" | jq .         # NDJSON event stream
weigh ask -m claude-opus-5 --max-cost 0.25 "What does src/agent.ts do?"
weigh ask --resume ~/.weigh/sessions/<file>.jsonl "And the tests?"
weigh ask --repo ~/code/other-project "What changed on this branch?"
```

A question always needs `ask`. `weigh` with no command prints the help, and so does a command
that is a group of verbs, such as `weigh config`, when no verb follows it. An unknown command
is refused, so a typo never calls the model.

The question is never read from stdin, so `weigh ask` with no question is refused instead of
waiting on a pipe. Pass a long question as an argument: `weigh ask "$(cat question.txt)"`.

It reads, searches and answers. It cannot change a file, run a command or fetch a URL, so
*"fix the lint errors"* gets you a patch to apply yourself — the tools to apply it do not
exist in the request. This path is the one that carries transcripts and memory; a review keeps
a [stored review](stored-reviews.md) instead, and reads memory without writing to it — what a
review is told is under [repository context](context.md).

What it is doing goes to stderr while it does it, and stops when the answer starts:

```
[0:00]  ask    claude-sonnet-5 · high effort · ~/code/weigh
[0:03]  grep   severity  in .
[0:10]  read   src/findings.ts

Found it in `src/findings.ts:15` …
```

## Sessions

An `ask` run appends a verbatim transcript to `~/.weigh/sessions/<timestamp>.jsonl` — one JSON
object per message. A review writes no transcript; it writes a [stored review](stored-reviews.md)
instead, and `--no-session` suppresses that. This is separate from memory and serves a different
purpose:

| | Session JSONL | Memory (Mem0) |
|---|---|---|
| Holds | the verbatim exchange | distilled durable facts |
| Scope | one run | every run, forever |
| Lives | local disk, gitignored | Qdrant or Mem0 Platform |
| Feeds | `--resume` | automatic recall |

The two are linked: the session id becomes the memory `runId`, so every memory can be traced
back to the transcript that produced it (`weigh memory list --session <id>`).

```bash
weigh sessions list --limit 10        # newest first, with a preview of each opening prompt
weigh sessions prune --keep 50 --yes  # delete all but the newest 50
weigh ask --resume ~/.weigh/sessions/<id>.jsonl "and the tests?"
weigh ask --no-session "one-off"      # write no transcript for this run
```

Transcripts accumulate indefinitely unless you set a retention:

```bash
export WEIGH_SESSION_RETENTION=200     # keep the newest 200, pruned on each run
```

`0` (the default) keeps everything — silently deleting the only local record of a run is
something to opt into, not inherit. `weigh sessions prune` likewise refuses to act without
`--keep` (or a configured retention) *and* `--yes`.

> **`--no-session` has a memory side effect.** With no transcript there is no session id, so
> memories from that run are still written and still recalled, but carry no `runId` — they
> cannot be traced back to a conversation, and `memory list --session` will never surface them.
> Use `WEIGH_MEMORY=0` if what you actually want is to skip memory.

In `--json` mode the first line announces the session, which is otherwise unknowable from the
outside:

```json
{"type":"session","id":"2026-09-12T13-46-26-039Z","path":"~/.weigh/sessions/2026-09-12T13-46-26-039Z.jsonl"}
```
