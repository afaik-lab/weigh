# Answering a review

A review that is read and forgotten is a linter with opinions. The cycle this is for: Weigh
reports, you answer — by fixing it, or by saying why you will not — and your answer changes the
next review. `weigh answer` is that answer:

```bash
weigh answer "#3 is intentional, we validate at the edge src/api/dto.ts:12"
weigh answer "#1 is incorrect, the guard is at src/cart.ts:40"
weigh answer "#2 is out of scope. #4 wont fix"
weigh answer "#1 is confirmed" --review 2026-10-20T11-01-55-419Z-b315
weigh corrections list [--all]
weigh corrections promote [--dry-run]
weigh corrections export [--include-code] [--all-repos]
```

Quote the message. A shell reads an unquoted `#3` as the start of a comment, so
`weigh answer #3 is intentional` arrives as a bare `weigh answer` — which refuses, costing
nothing, because the verb carries the intent and the text only carries the ruling.

Nothing is re-reviewed and no model is called now. The next `weigh review` of the branch does
that: with no new commits it would normally stop, but an `intentional` or `incorrect` ruling on
one of the last review's findings sends it on to [re-review the same commit](stored-reviews.md#rulings-since-the-last-review).
`#3` means the finding the last review of this
branch printed third, read back out of `~/.weigh/reviews`, and the ruling is recorded against
that finding's fingerprint — the content anchor, so it still means the same finding after the
code around it moves. What it hit is echoed back, because a number is only as good as the finding
it lands on.

## Not every "no" means the same thing

| Label | Means | What it does |
|---|---|---|
| `incorrect` | the review misread the code | a refute pass may kill the finding on it · every branch · teaches |
| `intentional` | deliberate; how this repo does it | the same, and it is a rule of the house once promoted |
| `wont-fix` | a real defect, deprioritised | not reported again on this branch · still believed |
| `out-of-scope` | real, but not this change | the same, on this branch |
| `confirmed` | the finding is right | nothing to a later review — it is a labelled example |

A later review reads them back. The two that concede the defect is real take the finding out of
the report without a model call — it is not an argument, it is a decision about what to raise —
and they are listed as suppressed, in the words of whoever ruled:

```
── suppressed ──────────────────────────────────────────────── 1 not reported ──

  total.js:8
  average() assumes items has .length while total() only requires it be iterable
  answered · 67b13a107f05e66c
  ricardolopes ruled it wont-fix on 2026-10-22: "baskets are always arrays here
  and the cost of changing average() is not worth it this sprint"
```

That happens last, after what the previous review carried is back in the set, so a ruling catches
the carried copy of a finding as well as a fresh report of it — and before the recommendation is
formed, because blocking a change over a defect somebody deliberately deprioritised would be the
loudest possible way of reporting a finding the report itself may not mention. The reconciliation
still says `still open`: the defect is there, it is believed, and nobody fixed it.

The two that dispute the finding leave it in the report, and are what a `--refute` pass may stand
on. Its `corrected` ground means "a human already ruled on this exact finding", and that is the
one ground it cannot be the only witness to: the ruling is looked up by fingerprint and printed
under the finding in the brief, so a kill on it points at something a reader can go and check.
A `wont-fix` is never printed there and can never ground a kill, however the pass phrases one —
that is the whole reason the five labels are a table rather than a list.

## What a ruling teaches

The two that dispute the finding are also the two that teach, and what is promoted is **the
reason, not the ruling**. Both labels were made to supply one, which is what makes this possible:
"you misread line 8" generalises to nothing, while the sentence written under it — "baskets are
validated as arrays at `src/dto.ts:12`" — is a fact about the code that holds next week too.
It goes in verbatim. A model asked to phrase it better is a model paraphrasing an invariant, and
a claim in your own words is one you recognise when a later review quotes it back.

```
$ weigh answer "#1 is intentional, new formatting helpers here are named in snake_case"
Recorded 1 correction against review 2026-10-28T09-14-02-311Z-7c41.
…
Promoted to what this repository is like — 1 claim(s):

  convention: new formatting helpers here are named in snake_case
```

An `intentional` becomes a `convention` that applies everywhere, because a convention the
reviewer only hears about when it touches one file is one it will break in the next. An
`incorrect` becomes an `invariant` globbed to the file it was about and the file it cited — the
fact is durable while the misreading was local. Both carry the code as evidence — the finding's
own line, and anything you cited beside it — and both are written with `source: correction`, the
one source that marks a sentence nobody inferred.

This is the difference between a filter and a loop. A ledger lookup runs forever: the finding is
produced on every review and taken out again afterwards. A promoted claim reaches the reviewer
before it forms a view, so the finding is never produced. One rule keeps that safe — what is
written is a positive claim about the code, never an instruction about reviewing. "qty is
validated at dto.ts:12" is falsifiable, and deleting the validation brings the finding back;
"stop reporting overflow in total.js" would teach the reviewer towards silence, which is the
failure nobody ever finds out about.

Promotion happens as the ruling is recorded, and it cannot cost you the ruling: the ledger is
written first, and anything the store refuses becomes a warning on stderr. With no backend
configured that warning names `weigh corrections promote`, which is the repair path for every
ruling made before a backend existed — it reads the ledger, skips what the store has already
learned, and is safe to run twice. `weigh corrections promote --dry-run` needs no backend at all
and prints what each ruling would teach. `--no-promote` records a ruling and teaches nothing
from it, for a reason that is true of this branch only.

The split is the point. Feeding corrections into refutation is the most direct way to teach a
reviewer to suppress real bugs, so the two labels that concede the defect is real can never
become grounds for killing a finding, and they teach nothing either: a `wont-fix` accepted as a
refutation ground would teach Weigh to stop mentioning known defects, which is the one failure
here nobody ever finds out about. The defect is real, the review should go on finding it, and
only the report stays quiet.

**Cite or die.** A correction is the one input that can silence a real finding, so the two that
can do it carry what the finding carried. `incorrect` needs a reason *and* a path — "you misread
this" is answerable only by pointing at what the code says, and a cited path that is not in the
repository is refused. `intentional` needs the convention in words. The three that concede the
finding is real need neither, because they take nothing away from a later review.

Rulings are kept in `~/.weigh/corrections/<repo>.jsonl`, one line each, appended. Not in the
memory store: a correction has to be recordable on a machine with no backend configured, and a
refuter asking "did a human rule on this" needs a definite no rather than the silence of a store
that is down. The general truth goes to the store instead — promotion writes the reason out as a
convention or an invariant claim, where recall by meaning is the whole point.

They do not cross machines yet. The file is keyed to the absolute path of your checkout, so a CI
runner is a different repository and its home directory is deleted with the container. What a
ruling teaches is in the store, which is the half that could travel — but its scope is
`repo:<repo>` keyed the same way, so today it does not. Both halves wait on an identity that is
neither a path nor a person: the remote's `owner/repo`, and a user that is a team. That arrives
with the GitHub work.

Ruling again on a finding is how you change your mind: both lines stay, the later one is in
force, and `--all` shows everything ever said.

## Sharing your rulings

Your rulings are the best data there is on whether a review is right. If you want to share them,
`weigh corrections export` writes them to a file. It sends nothing. Read the file, and send it if
you are happy with what is in it.

```bash
weigh corrections export                       # this repository, to ./weigh-rulings.json
weigh corrections export --all-repos           # every repository you have ruled in
weigh corrections export --out rulings.json -y # another file, replacing it if it exists
weigh corrections export --include-code        # add file, line, body, evidence and suggestion
```

The file has one entry per finding, with the latest ruling on it from any branch:

```json
{
  "fingerprint": "6c349617bd72d368",
  "repo": "3f9a1c27b0e4",
  "ruling": { "label": "incorrect", "reason": "qty is validated at src/dto.ts:12", "at": "2026-12-10T14:02:11.000Z" },
  "finding": { "title": "Missing null guard on item.price", "severity": "high", "confidence": 0.8, "category": "correctness" },
  "review": { "id": "2026-12-10T13-55-02-118Z-b315", "weigh": "0.7.0", "model": "claude-sonnet-5-5", "found": true }
}
```

What is never in it: who ruled, branch names, and the path of your checkout. `repo` is a hash of
that path, so entries from one repository stay together without naming it. Code is left out
unless you pass `--include-code`. Your reasons are copied as you typed them, so read them too.

The finding is read from the stored review the ruling was made against. If that review is gone,
or cannot be read, the entry is written from the ledger's own copy of the finding. That copy has
no confidence and no body, so those are `null`, `found` is `false`, and the command says which
reviews it could not read.

