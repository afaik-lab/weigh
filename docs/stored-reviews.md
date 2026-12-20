# Stored reviews

Every review is written to `~/.weigh/reviews/<repo>/<id>.json`, where `<id>` is the run's own
name and `<repo>` is the repository it was about. The file is exactly what `--json` prints, plus
that id and a timestamp — one shape, because two serialisations of one review would drift and
nothing would notice until something read the wrong one.

```bash
weigh review --base main              # … and the footer says where it was saved
weigh review --base main --no-session # run it, keep no record
WEIGH_SESSIONS=0 weigh review        # the same, for every run
weigh config path                     # reviews  ~/.weigh/reviews
```

Three things need a review that outlives its run. One is built — handing the next review of this
branch what this one found, below — and two are not: naming a finding from a review you have
already read, and refuting one without re-running it. Each is keyed to the finding's fingerprint,
which is a function of the code the finding points at, so a stored finding is the same finding by
name. That is what the record exists to preserve.

`weigh corrections export` reads them too. Each ruling is joined to the finding in the review it
was made against, which is where its confidence comes from. The record's `run.weigh` says which
weigh ran the review, and the export carries it. Reviews written before that field was added
export it as `null`. See [Sharing your rulings](answering.md#sharing-your-rulings).

It lives under `~/.weigh` rather than the cache beside the worktrees. A clone can be deleted
and fetched again; a review is the only copy of what a run found.

The id is minted when the run starts and does not come from the file, so a review has a name
whether or not anything was written — and `--no-session` costs you the record without costing
the run its identity. Reviews are not pruned: `sessionRetention` is about transcripts, and
silently deleting the thing a later run reconciles against is not a default anyone wants.

## Reading one back

```bash
weigh show                                         # the last review of this branch, as the run printed it
weigh show 2026-10-20T11-01-55-419Z-b315           # one review, by the id its footer printed
weigh show ~/.weigh/reviews/…/<id>.json            # or by its path
weigh show --format markdown > review.md           # the same review as markdown
weigh show --json                                  # the record as stored
```

`weigh show` prints a stored review without running anything. With no review named it picks
the review `weigh answer` would rule on: the last one of this branch, refused on a detached
HEAD. An id is looked up across every repository unless `--repo` narrows it, because the id is
what you were handed and should be enough to find the review.

`--format` picks how it is printed:

- `text`, the default, is the report the run printed. `weigh review` draws its report from the
  record it has just written, so the two are the same. It is coloured on a terminal and plain
  in a pipe.
- `markdown` is the same review for an issue, a file, or anywhere markdown is read. It is laid
  out like the Weigh panel in Orca: the verdict, the summary, each finding with its severity and
  confidence, then earlier findings, what was not reported, coverage, and the run details under
  the panel's labels. It is plain CommonMark with GFM tables and fences, and no HTML, so it reads
  the same rendered or as raw text. Nothing is wrapped to a width. The model's prose has its HTML
  escaped and its `@mentions` and `#12` references broken, so pasting it on GitHub notifies
  nobody and links nothing. The run details name the review's id rather than the local path it
  was saved to.
- `json` is the record as stored, which is the JSON `review --json` printed when the run ended.
  So `#3` is `findings[2]` in both, and a reader written against one reads the other. `--json`
  is the short way to ask for it, and asking for both `--json` and another format is refused.

Every format numbers the findings the same way, so `#3` means one finding whichever you read.

## A second review of the same branch

A branch that has been reviewed before is reviewed differently. The run is shown only what changed
since the commit the last review was at, plus the findings that review left standing. It is told to
rule on each of those rather than report it again, and to report something new only when the
changes since introduced it — a regression, citing the changed line that caused it. Coverage is
counted over the same narrower set of files, and the report says so: `read 3 of 3 files changed
since the last review`. The summary and the recommendation still speak for the whole branch, with
whatever is still open counted in:

```
── since the last review ───────────────────────────── 1 still open · 1 fixed ──

  still open  total.js:3  Number() coercion on price lacks test coverage…
              Number() coercion on line 3 remains without test coverage or
              documented intent
  fixed       total.js:8  Division by zero in average() for empty arrays…
              Guard clause `if (items.length === 0) return 0;` on line 8
              prevents division by zero before it occurs
```

| | Means |
|---|---|
| `still open` | the defect is still there, as described |
| `superseded` | still there, but the code moved — reported again as a new finding under a new fingerprint |
| `fixed` | this change removed it, **and** the review cited the lines that did |
| `unverified` | the review could not tell, or did not rule on that fingerprint at all |
| `answered` | someone ruled it `intentional` or `incorrect`, and the review found their reason holds |

Only a `fixed` that cites the code which fixed it takes a finding out of the report, or an
`answered` on a finding someone did rule `intentional` or `incorrect`. An `answered` with no
such ruling on record is kept as `still open`, and an answered finding is listed under suppressed
with the ruling it was taken out on. Everything
else is carried back in, in its own words and under its own fingerprint, and that matters more
than it sounds. The model is told not to restate what it was handed, so a continuation whose
findings are all known has nothing to report and will answer `approve` — the run above did
exactly that, and the carried finding is what raised the recommendation to `NEEDS WORK`. Without
carrying them, a still-open critical defect would print as `APPROVE · nothing to fix`.

A run is a continuation when the last review of the same branch finished, was taken against the
same base and merge base, and was not a review of the working tree — `--uncommitted` has no commit
to be a baseline from. Anything else is a fresh review, which is always the safe answer. The
footer names what it is standing on, and where the change it was shown starts:

```
continued  2026-10-19T20-52-32-604Z-c381 · shown changes since fc7510ff
```

An amend or a force-push that keeps the merge base still works: the run compares the files at the
last reviewed commit with the files now, whatever happened to the history in between. When that
commit is no longer in the repository — garbage-collected, or never fetched into this clone — the
run warns, is shown the whole branch instead, and is asked to review it as usual; the footer then
drops the `shown changes since` part.

When nothing has changed since the last review there is nothing to look at, and the run stops
before the model is called. It prints no report and writes no record, so the last review stays
the one the next run continues from:

```
No changes since review 2026-10-19T20-52-32-604Z-c381 at fc7510ff; its 3 finding(s) stand.
Pass --fresh to review the whole branch again.
```

If the working tree has changes the run left out, it also says to pass `--uncommitted`.

### Rulings since the last review

The exception is a [ruling](answering.md) recorded after that review. `weigh answer` can change
what the review should say without any code changing: an `intentional` or `incorrect` reason may
answer a finding, and the recommendation should follow. So when someone has ruled one of the last
review's findings `intentional` or `incorrect` since, the run re-reviews the same commit instead of
stopping. Other rulings do not start one: a `wont-fix` or `out-of-scope` needs no judgement, a
`confirmed` changes nothing, and a ruling on a finding this review did not report cannot answer
one of its findings. The re-review is still shown every ruling recorded since.

A `wont-fix` or `out-of-scope` takes effect at the next review that runs, with no call of its own.
On a commit already reviewed no review runs, so until there is a new commit the stop message says
how many findings are waiting to drop out:

```
No changes since review 2026-10-19T20-52-32-604Z-c381 at fc7510ff; 2 of its 3 finding(s) stand.
1 ruled wont-fix or out-of-scope since — they drop out at the next review that runs, once there is a new commit.
```

A re-review is not a fresh review. It is handed the last review's findings and the new rulings,
and its job is to rule on those findings in the light of what was said. It may call a finding
`answered`, and that takes the finding out only when someone did rule it `intentional` or
`incorrect`. It may not call a finding `fixed` or `superseded`, since the code has not changed; a
ruling like that is kept as `still open`. New findings are not expected. The few it may report are held to a higher bar:

- a new `low` or `nit` finding is held back, whatever its confidence;
- any other new finding needs `rereviewConfidenceFloor` (default `0.8`,
  `--rereview-confidence-floor`, `WEIGH_REREVIEW_CONFIDENCE_FLOOR`).

Held back is not deleted. Those findings are listed as suppressed, with their rating, and the
footer counts them. The last review's findings are not held to either rule. A re-review applies
`wont-fix` and `out-of-scope` rulings without asking the model, as every review does.

An `--uncommitted` run does not re-review. The rulings are about the last reviewed commit, and a
review of the working tree is not a review of that commit. With nothing changed it stops as
above, and adds how many of those rulings are waiting and that a run without `--uncommitted` takes them.

A re-review writes a record like any other, so the next run continues from it. With no rulings
since that one, the next run stops as above. The footer says which kind of run it was:

```
continued  2026-10-19T20-52-32-604Z-c381 · re-reviewed for 2 ruling(s) recorded since
```

With
`--refute`, only the findings a continuation reported for the first time go to the second pass;
the ones it carried from the last review are left as they were.

`--fresh` forces that fresh review even where a usable record exists, and `continuation` (or
`WEIGH_CONTINUATION=0`) does the same for every run. Both only stop a record being *read* — the
review is still written, so the next run can continue from it:

```bash
weigh review --base main --fresh      # judge this branch on its own, once
WEIGH_CONTINUATION=0 weigh review    # judge every branch on its own, always
```

Worth having while the prompt is being tuned, where two runs of the same branch have to be
comparable, and anywhere a review is meant to stand on nothing but the change in front of it.
`--fresh` skips [rulings](answering.md) for the same reason: a suppression is exactly the kind of thing
that makes two runs differ for a reason that has nothing to do with what is being tuned. The
config switch is narrower — it only stops the prior review being read.
