# Reviewing a branch

```bash
weigh review --base main                     # review the branch
weigh review --uncommitted                   # review the working tree as it stands
weigh review --base main --refute            # put the findings to a second call
weigh review --base main --fresh             # ignore the last review of this branch
weigh review --base main --confidence-floor 0.5   # withhold what the model is unsure of
weigh review --base main --json | jq .findings
weigh review --base main --format markdown > review.md   # the report as markdown
weigh review --base main --dry-run           # what a review would be handed, no model call
weigh review --base main --dry-run --json | jq .estimate
weigh show --json | jq '.findings[].title'  # read the last review back, no re-run
weigh answer "#3 is intentional, we validate at the edge"    # rule on the last review
```

`weigh review` assembles the context a review runs on — repository profile, the full list
of changed files, and as much of the diff as fits a budget — and `--dry-run` prints it
without calling a model, so the size of the job is visible before it is run.

The report is printed as text by default. `--format markdown` prints the same review as
markdown, for a pull request or an issue, and `--format json` (or `--json`) prints the stored
record. Every format is drawn from the record the run has just written, so `weigh show` prints
the same thing later; see [stored reviews](stored-reviews.md). Markdown covers the report only:
a dry run, and the line saying nothing changed since the last review, are text unless JSON is
asked for.

## Models

```bash
weigh models          # what this install can actually run, fetched live
weigh review -m opus  # short names work
```

Names resolve against the **Claude Code install**, not a list baked into Weigh. That
matters for one reason: a static table makes `opus` keep meaning the Opus that existed
when the table was written — silently, long after a newer one ships. The catalogue is
cached at `~/.weigh/cache/models.json` and refreshed in the background by any run that
was already spawning a subprocess, so it costs nothing and tracks releases on its own.
`weigh doctor` reports its age.

Two kinds of short name, and the difference is deliberate:

| You type | Means | Resolves |
|---|---|---|
| `opus`, `sonnet`, `haiku` | "the one you have" | via the catalogue — **floats** to the current model |
| `opus-5`, `sonnet-5` | that version | pinned, forever |

Anything that reads as a Claude model id is passed through untouched, including
provider-prefixed ones — `anthropic.claude-opus-5` on Bedrock,
`claude-opus-4-5@20251101` on Vertex. The catalogue is a *picker*, not a whitelist:
`claude-opus-5` runs fine while appearing nowhere in it, so Weigh never refuses a model
on its say-so. A name that matches nothing and looks nothing like a model id is a typo,
and fails before a subprocess starts, with the list.

## Reasoning depth

`--effort` (or `WEIGH_EFFORT`) sets how hard the model thinks before answering:
`low`, `medium`, `high`, `xhigh`, `max`. The default is `high`.

Review is the case effort exists for — the work is judging whether code is correct, which
is reasoning rather than retrieval, and the failure it guards against is a confident
finding about code half-understood. Lower it for smoke tests, raise it when a diff is
subtle enough that being wrong costs more than the tokens. The footer reports the level
beside the model, since neither a cost nor a depth of reading means much without it.

## What the cost means

A review prints a cost in dollars in its footer. With `--json` it is `run.usage.cost` in a
review, and `usage.cost` in a `weigh ask` run's final `done` event. The SDK works it out from the
tokens the run used, at Anthropic's API prices.

- **With an API key** it is what the run is billed.
- **With a Claude Code subscription login** nothing is billed per run. The figure is what
  the same run would have cost through the API: a measure of how big the run was, not money
  spent. Usage counts against your plan's limits instead.

Weigh cannot tell which login a run used, so it labels the figure `at API prices` either way.
`--max-cost` is measured in the same dollars, so it still stops a run on a subscription:
read it as a ceiling on how much work a run may do.

## When a run hits a ceiling

`--max-cost` and `--max-steps` are backstops, and a run that reaches one has still done
work: it read files, spent tokens, and may have found things. That is all reported.

```
INCOMPLETE  nothing reported

This review did not finish: it reached the ceiling of $0.02. Raise --max-cost to
let it run longer. It opened 1 of 13 changed files and reported nothing before
it stopped. Treat the absence of findings as unknown, not as approval.

stopped    it reached the ceiling of $0.02. Raise --max-cost to let it run longer.
reported   via nothing — the run stopped before it reported
```

The verdict is `INCOMPLETE`, never `APPROVE`. An approval asserts that nothing else is
wrong, and a run that stopped early has not established that — findings it did reach are
still reported, since they are true whatever stopped the run. In `--json` the verdict
carries `complete: false` and **no `level` field**, so a consumer gating on
`verdict.level === 'approve'` fails closed rather than open; `floor` holds what the
findings support. The exit code is `1`.

| Exit code | Meaning |
|---|---|
| 0 | The review ran to the end |
| 1 | It stopped early, or failed |

## The coverage floor

A review that reports on code it never opened is a guess, and nothing in the model's
incentives stops it: left alone, a measured run read 4 files of a 55-file diff and filled
in the schema. So a run that has not opened `WEIGH_COVERAGE_FLOOR` of the changed files
is refused when it tries to report, told which files it skipped, and sent back. It is
refused at most twice — a run that ignores two nudges spends the budget that should have
paid for the review, so the third attempt is allowed through and the footer says it was
sent back.

The floor counts only files a run can fairly be held to: deleted files have nothing to
open, binaries nothing to read, and lockfiles are not what anyone means by looking at the
change. Reported coverage still counts every changed file — that number is meant to be
honest about the diff, not flattering about the run.

```
[0:22]  report
[0:22]  back   read 0 of 5 — sending it back
[0:24]  read   .env.example
...
coverage   read 5 of 5 changed files
reported   via the review schema · sent back once for coverage
```

## The confidence floor

Every finding carries the model's own estimate that it is real. `--confidence-floor`
(or `WEIGH_CONFIDENCE_FLOOR`) sets how sure it has to be before the finding is reported.

It withholds rather than deletes. What falls below the floor is listed in the same
suppressed section a refuted finding lands in, with the number it was rated and the number
it missed:

```
── suppressed ──────────────────────────────────────────── 2 not reported ──

  src/cart.ts:1
  Race between the cache write and the invalidation
  confidence · 358f1eade1576846
  the reviewer rated it 0.35, below the 0.50 floor

withheld   2 findings below the 0.50 confidence floor · listed above
```

That is the point of it. The floor is a number you guessed at, and the only way to tell
whether you guessed well is to see what fell below it — a floor that silently deleted
findings would hide the evidence you need to set it.

**The default is `0`, which reports everything.** Every other default in Weigh is a
judgement it is entitled to make; this one is not. Which of a model's doubts are worth
acting on depends on the repository, so run a few reviews, read what comes back at 0.4 and
0.5, and then set it.

The floor is applied before the verdict is formed, so a finding too uncertain to report is
also too uncertain to block a merge.

A [re-review](stored-reviews.md#rulings-since-the-last-review) has a second, stricter floor for
the findings it reports for the first time: `--rereview-confidence-floor` (or
`WEIGH_REREVIEW_CONFIDENCE_FLOOR`), `0.8` by default, and new `low` and `nit` findings are held
back whatever their rating. Unlike the floor above, this one is on by default. A re-review reads
code that has not changed since the last review read it, so a new finding is the exception, and
without a bar each re-review would report a fresh batch of small ones. What it holds back is
listed as suppressed, and counted on its own footer line:

```
held back  2 new findings · low, nit, or below 0.80 · listed above
```

## A second opinion on the findings

`--refute` puts the findings a review produced to a second model call, told to kill them
rather than defend them — a reviewer grading its own homework is how false positives ship.
It is off by default because it roughly doubles the calls a review makes. To have every
review refuted, set `refute` (`weigh config set refute true`, or `WEIGH_REFUTE=1`), and
pass `--no-refute` to skip the pass for one run.

The second call rules on findings and does nothing else. It cannot add one, reword one or
move its severity, and it may only kill on three narrow grounds: the code says otherwise,
a house convention says otherwise, or a human already marked the finding incorrect or
intentional. *"I am not convinced"* is not among them — a pass allowed to drop what it
merely doubts will drop real findings, and silently. Anything it kills is shown with its
ground and its reason:

```
── suppressed ───────────────────────────────────────────── 1 not reported ──

  src/reviewer.ts:57
  Division by zero in CoverageLedger.ratio
  code · 24c2c4106dd3c717
  src/reviewer.ts:57 already guards the zero case — no NaN is produced.

refuted    a second pass dropped 1 of 3 · listed above
```

The pass fails safe: a call that errors, hits a ceiling or returns nothing parseable drops
nothing and says so. `--max-cost` is shared between the two calls rather than granted to
each, and a review that did not finish is not put to a pass at all.

Killing a finding can change the recommendation, since the verdict is floored by the
findings that support it. A `BLOCK` that existed only because of a dropped finding is
lowered and says what it was lowered from; a `block` the reviewer chose for itself stands,
because a pass that never saw the change cannot overturn one — and must never be able to
manufacture an approval.

`--repo` names the repository to review; without it, Weigh resolves the one containing
the working directory (a subdirectory resolves to its root, and a linked worktree to that
worktree). Every tool is rooted there and confined to it: paths the model asks for are
relative to the repository, and traversal, absolute paths, and symlinks pointing out of
the tree are refused. The model is acting on the contents of someone else's branch, so
that last one matters — a committed symlink would otherwise be a working way to read
files from the machine running the review.

Run it in-place with `bun run src/cli.ts …` if you'd rather not use the linked binary.

> **`weigh: command not found`?** `bun link` puts the binary in `~/.bun/bin`, which is
> only added to `PATH` by bun's own installer — a Homebrew bun leaves it out, so `bun`
> works and `weigh` does not. Add it:
>
> ```bash
> echo 'export PATH="$HOME/.bun/bin:$PATH"' >> ~/.zshrc && exec zsh
> ```
>
> If it is on `PATH` and still fails with *permission denied*, the link is fine and the
> target lost its executable bit — `bun run build` sets it, `tsc` alone does not.

| Exit code | Meaning |
|---|---|
| 0 | Success |
| 1 | Agent, API, or usage error |
