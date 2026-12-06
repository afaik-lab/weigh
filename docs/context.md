# Repository context

What a review cannot read off a diff is what the repository is *like* — which service owns the
tokens, which patterns are deliberate, which file everything breaks in. That is written down
separately, and `weigh context` is the only way in:

```bash
weigh context add --repo ~/code/app <<'JSON'
{ "kind": "invariant",
  "statement": "All Volvo API calls go through VolvoAuthService; nothing else holds tokens",
  "evidence": ["apps/api/src/auth/volvo-auth.service.ts:1-40"],
  "confidence": 0.9 }
JSON

weigh context add --if-new < claims.json # write only what is not held already
weigh context list                      # what is remembered about this repository
weigh context search "how is auth done?"
weigh context remove <id>               # take back one claim, by the id list prints
weigh context list --stale              # claims whose cited files changed since they held
weigh context clear --yes               # forget this repository, and only this one
```

One claim or an array of them, on stdin. Five kinds — `architecture`, `convention`,
`invariant`, `hotspot`, `glossary` — and four fields that matter:

| Field | Rule |
|---|---|
| `statement` | one sentence, true of the repository rather than of a change |
| `evidence` | **required.** Where it can be checked: `path`, or `path:12-40` |
| `applies` | globs this claim governs, or `["*"]` for a rule of the house. Optional |
| `confidence` | 0 to 1; `0.7` when a writer offers none |

Each claim is stamped with the commit the repository was at when it was written, unless the
writer names one in `provenance.commit`. That is what tells a claim that went stale apart from
one that never held: the lines it cites can be read at that commit.

Evidence is required because context goes stale silently, and an agent confidently describing an
architecture that was refactored away is worse than one with no context at all. A claim nobody
can check is refused rather than stored.

Claims are stored verbatim — `infer: false` — rather than handed to the backend's own extractor.
A paraphrase of an invariant is not the invariant, and nothing downstream could check it. For
the same reason the prompt path's blanket capture is now **off** by default
(`WEIGH_MEMORY_CAPTURE=1` brings it back): an untyped extraction of a conversation is not
something a review can read or verify.

This is also the seam the priming skill is written against — an agent that explores an
unfamiliar repository and writes what it finds through this CLI. One writer, one schema, one
place a malformed claim is refused.

## Writing only what is new

`context add` writes whatever it is handed, and a claim written twice is recalled twice and
paid for twice in every review it reaches. `--if-new` checks each claim first:

- **The same sentence is skipped.** Case, spacing and a closing full stop do not make it new,
  and neither does filing it under another kind. A sentence repeated within one batch is
  written once.
- **The same fact in other words is held back.** A claim whose meaning is close to a held
  one, at `knowledge.similar` (0.75) or above, is not written. The reply names the held claim
  and how close it is, so a person or the writing skill decides; write it again without
  `--if-new` if it is a different fact.

```text
$ weigh context add --if-new < claims.json
Remembered 1 claim about repo:app-1f2e3d4c.
Skipped 2:
• Each file holds a single class named after it
  close to c71e8035-… (similarity 0.843): "One class per file, named after the class, …"
• The review is read-only: a PreToolUse hook confines every tool call to the workspace root
  repeated earlier in this batch
```

With `--json`, the reply has `skipped` beside `added`: each entry is the `claim`, a `reason`
(`held`, `repeated` or `similar`) and the `match`. The check reads before anything is written,
so a store that fails it writes nothing.

The floor is measured, not judged. On this repository's own claims, reworded duplicates came in
at 0.79 – 0.89 and related but different claims at 0.71 – 0.74. That is close, which is why a
match above the floor is held back for a decision rather than dropped. Closeness is the vector
similarity alone, not mem0's search score, which blends in keyword matches and is scaled by
what else the search found — the same pair scored 0.92 in one store and 0.49 in another.

`/weigh:prime` and `/weigh:claim` write new claims with `--if-new`, and replacements without
it, since a replacement reads like the claim it replaces on purpose.

## Keeping claims current

A claim cites code, and code moves. Each claim records the commit it was written at, and
`context list` can narrow to the claims worth reading again:

```bash
weigh context list --stale                      # cited files changed since the claim last held
weigh context list --path apps/api              # claims about one part of the repository
weigh context list --stale --path apps/api --limit 30
weigh context confirm <id> [<id>…]              # read again, still holds: stamp it at HEAD
```

`--stale` asks git which files changed between each claim's commit and HEAD, one diff per
distinct commit rather than one per claim, so a thousand claims from five priming runs cost
five diffs. A claim with no commit, or one git no longer has, counts as stale. `--path` keeps
the claims that cite a file under the path or whose glob could match one there; a house rule
matches every path. `--limit` caps what is printed, and `matched` says how many there were, so
a refresh can work through them in batches.

`confirm` is the other half. It stamps a claim as verified at the current commit, keeping its
id, its text and when it was written, and `--stale` stops offering it until its files change
again. It refuses a claim whose cited files have uncommitted edits: the stamp names a commit,
and code no commit holds is not something a later refresh can compare against. It is checked
like `remove` — every id must be a claim about this repository, or nothing is confirmed.

What `--stale` cannot see is a claim that went wrong while its own files stayed the same,
such as a convention new code elsewhere stopped following. Reviews catch those, when a
finding contradicts the claim and you rule on it.

## Taking a claim back

`context remove <id> [<id>…]` deletes single claims and leaves the rest of the repository.
`context list` prints each claim's id, and `context add --json` returns the ids it wrote, so a
writer that got one wrong can take it back at once. Before this the only way back was
`context clear`, which forgets every right claim along with the wrong one.

Each id is checked before anything is deleted. It must be a repository claim, not one of the general
notes Weigh keeps about you from `weigh ask` sessions, and it must be about this repository: a claim about another one is refused, and the
error says which repository it is about. One bad id refuses the whole command, so a typo never
leaves half a retraction done.

Once every id passes, the deletes run eight at a time. If the store fails partway, the others
still finish, and the error names both sides — `Removed 2 of 3 claims (a, c). Not removed: b
(…)` — so you retry only the ids it lists as not removed. `confirm` works the same way.

It takes no `--yes`, because an id points at one claim on purpose. What was removed is printed
whole, and `--json` prints it in the shape `context add` reads, so undoing a removal is one
pipe:

```bash
weigh context remove <id> --json | jq '.removed' | weigh context add
```

The claim comes back with a new id and its original provenance.

## What reaches a review

Claims go into the review context *before* the model forms a view of the change. That is the
whole point: a convention the model is told about late produces a finding every run that a
refute pass then has to kill, which costs a call, reads as noise and teaches nobody anything.

Three scopes, three labelled blocks, never interleaved — what this repository is like, what has
been said about this change, and how you review. The facts are different in kind, and a flat
list invites a personal preference to be read as a repository invariant.

Repository claims are found four ways:

| Mechanism | What it is for |
|---|---|
| `applies: ["*"]` | the rules of the house. Always in, never searched |
| `applies: ["src/record/**"]` | a guarantee: the glob names a changed file, so the claim is in |
| similarity | queried from the **hunks**, one query per changed file, ranked and capped |
| listed | the thread on this branch, in full, and user scope |

Similarity is queried from the code rather than the path, which is the part worth knowing:
"TypeScript files do not use semicolons" has almost nothing in common with the string
`src/record/store.ts`, while a hunk that calls an auth service embeds next to a claim about
that service whatever package it lives in. The thread on a change is listed rather than
searched, because a correction that is the eleventh most relevant and therefore absent is the
silent failure this whole loop exists to prevent.

Only `WEIGH_KNOWLEDGE_FILES` of the changed files are queried, and which ones is code before
prose, biggest change first within each. Generated files and binaries are skipped outright, but
size alone would still be the wrong order: a README rewritten in one sitting is four hundred
lines that no claim is phrased in, and it would take the slot of the six-line change to the
service the claims are actually about.

See what a review will be told, without spending a model call:

```bash
weigh context recall                    # against HEAD, as the review would
weigh context recall --uncommitted      # against the working tree
```

It prints each claim with the mechanism that found it and its score, then the block as the
model will read it. Every number the retrieval is tuned by is a setting
(`WEIGH_KNOWLEDGE_*`), because they are numbers nobody can pick honestly from a design
document — this command is how they get picked against real claims and a real change.

Measured on a three-claim fixture: with the claims, `APPROVE · nothing to fix` in 21s and
$0.10, the summary naming the conventions it judged against. With `WEIGH_KNOWLEDGE=0`, the
same change, the same model: a nit about a cast the glossary claim explains, 80s and $0.14.
