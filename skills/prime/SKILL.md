---
name: prime
description: Explore a repository and write down what nimbus should know about it before it reviews a change there — its architecture, its conventions, the invariants that must hold, the files that keep breaking — as claims with cited evidence, through `nimbus context add`. Run again later, it rechecks the claims already held against today's code and proposes fixes. Only when the user asks to prime nimbus on a repository.
argument-hint: "[what to focus on, e.g. \"the api package\"]"
disable-model-invocation: true
allowed-tools: Bash(nimbus *), Bash(git log *), Bash(git ls-files *), Bash(sort *), Bash(uniq *), Bash(head *), Read, Grep, Glob
---

# Priming nimbus

nimbus reviews a change by reading its diff. What it cannot read off a diff is what the
repository is *like*: which service owns the tokens, which pattern is deliberate, which
file everything breaks in. Without that, a review flags a house convention as a defect, or
misses a broken invariant because nothing said there was one.

This skill explores the repository once and writes those facts down as **claims**. Every
later review of the repository recalls the claims that bear on its change. You are the
explorer; nimbus keeps the claims.

**What a wrong claim costs.** A claim is durable, and it is shown to every later review of
the files it matches. A confident claim about code that was refactored away is worse than
no claim at all. So: fewer claims, each one checked, beats many. When unsure, leave it out.

**The one rule.** Read the repository with Read, Grep, Glob, `git log` and `git ls-files`.
Talk to nimbus only through the `nimbus` command. Never read or write anything under
`~/.nimbus` or its memory store. If something you need cannot be done with a nimbus
command, stop and tell the user what is missing.

**Read every reply.** Never redirect, discard or truncate a `nimbus` command's output. Its
reply is how you know what was written or removed, and a refusal you did not read is a
change you will report wrongly.

**Not this skill's job.** Running reviews and recording rulings belong to `/nimbus`. Never
run `nimbus review`, `nimbus answer`, `context clear`, `memory clear`, or anything with
`--yes`. Never edit a file in the repository.

## Settings

These come from the plugin's settings. An empty value, or one that still reads like
`${user_config.…}`, means "not set": leave that flag out.

- Repository: `${user_config.repo}` → explore that path, and pass `--repo <path>` on every
  `nimbus context` command when set. Otherwise use the working directory.
- Memory backend: `${user_config.memory_backend}` → pass as `--memory-backend <b>` on every
  `nimbus` command when set.

## 1. Check nimbus first

```bash
nimbus doctor --json
```

- **`command not found`**: nimbus is not installed. Tell the user to install it from a nimbus
  checkout with `bun install && bun run build && bun link`. Stop.
- **`version` is older than 0.3.0**, missing, or `unknown`: tell the user to update nimbus.
  Stop.
- **A memory check is not `ok`**: these are `memory`, `qdrant`, `ollama` and `embedder`,
  whichever appear. Claims are stored in nimbus's memory, so priming cannot work without
  it. Show the check's `detail` and `fix`. Stop.
- Other checks (`auth`, `linear`, `models`) do not matter here.

## 2. Refresh what is already known

```bash
nimbus context list --json
```

With no claims, go to section 3. Otherwise this is a re-run, and the held claims come first:
code moves on, and a claim about code that was refactored away misleads every review that
recalls it. Check each held claim (with a focus, only the claims about that part) and give it
one of four outcomes:

| Outcome | When | What you propose |
|---|---|---|
| **holds** | the evidence still shows it | nothing |
| **moved** | still true, but the cited lines moved or the glob is out of date | a replacement with the new evidence or glob, the statement unchanged |
| **wrong** | no longer true, or never was | removing it, and a replacement only if something true takes its place |
| **duplicate** | another held claim says the same | removing the weaker one |

To find which claims to read closely, use the commit each was written at
(`provenance.commit`) and ask git whether the files it cites changed since:

```bash
git log --oneline <commit>..HEAD -- <path> <path>
```

Use the paths from `evidence` without their `:12-40` line ranges. No output means the files
did not change: the claim holds unless something you read while exploring contradicts it.
Output, or no `provenance.commit` at all, means read the cited lines again before deciding.

Two kinds of held claim are not yours to rewrite:

- **`provenance.source` is `correction`**: a person wrote that sentence when ruling on a
  finding. If the code now contradicts it, say so and propose removing it, but never reword
  it.
- **A house rule** (`applies: ["*"]`): propose a change like any other, but say it is a
  house rule. Only the user can keep, change or drop one.

Do not write a new claim the repository already holds, even reworded.

## 3. Explore

Spend most of the effort here. Read in roughly this order, and stop when you have enough
for the claims below. The goal is a reviewer's view, not a full map.

1. **What the repository says about itself.** README, CONTRIBUTING, docs, ADRs, a CLAUDE.md
   or AGENTS.md if present.
2. **Its shape.** Manifests (`package.json`, workspaces, `go.mod`, `pyproject.toml`, …), the
   top-level directories, `git ls-files` to see how big each part is.
3. **Its rules.** Lint and format config, tsconfig, CI workflows. A rule a tool already
   enforces is not worth a claim; a rule nothing enforces is.
4. **The code.** Entry points, then one or two typical modules in each main area. Read how
   errors, auth, data access, validation and tests are done.
5. **Its history.** Where the churn and the fixes are:

   ```bash
   git log --since="1 year ago" --format= --name-only | sort | uniq -c | sort -rn | head -30
   git log --since="1 year ago" -i --grep=fix --format= --name-only | sort | uniq -c | sort -rn | head -20
   ```

If the user gave a focus ("the api package"), keep the claims to that part.

**Check a pattern before calling it a convention.** Count it. "Errors are returned, not
thrown" needs a Grep across the area it governs, and the counter-examples looked at. If a
third of the files do it the other way, it is not a convention — or the claim must say where
it holds.

## 4. Draft, and show the user

Aim for **10 to 25 claims**. Each one:

```json
{ "kind": "invariant",
  "statement": "All Volvo API calls go through VolvoAuthService; nothing else holds tokens",
  "evidence": ["apps/api/src/auth/volvo-auth.service.ts:1-40", "apps/api/src/volvo/client.ts:12-30"],
  "applies": ["apps/api/src/**"],
  "confidence": 0.9 }
```

- **`kind`**, one of:

  | Kind | What it is | A reviewer uses it to |
  |---|---|---|
  | `architecture` | how the parts fit: who owns what, which way calls go | judge whether a change puts code in the right place |
  | `convention` | a deliberate, consistent way this repository does something | not flag it as a defect |
  | `invariant` | something that must always hold, and breaks things when it does not | catch a change that breaks it |
  | `hotspot` | a file or area that changes often and breaks often | read changes there more carefully |
  | `glossary` | what a name means here, when it is not obvious | read the code correctly |

- **`statement`**: one sentence, true of the repository rather than of a change, and
  specific to it. "Uses TypeScript" or "has tests" tells a reviewer nothing. Say what the
  reviewer should expect or check.
- **`evidence`** (required): `path` or `path:12-40`, only lines you actually read that show
  the claim is true. Not a file you inferred from its name. Every entry is a path in this
  repository: a count from `git log` or Grep belongs in the statement, not here. Two or three
  citations are better than one for a convention.
- **`applies`**: globs for the files the claim governs, as narrow as is true
  (`["apps/api/src/**"]`, `["src/**/*.repository.ts"]`). Leave it out when no glob fits; the
  claim is then found by similarity. **Never write `["*"]` on your own** — see below.
- **`confidence`**: how sure the evidence makes you. 0.9 means you read it stated or
  enforced; 0.7 means you saw it consistently in what you read; below 0.6, leave it out.

Leave out provenance: nimbus records the source and the commit itself.

**Rules of the house.** `applies: ["*"]` puts a claim into every review of the repository,
unsearched. A wrong one misleads every review, so you may not decide it alone. Draft such
claims with a normal glob or none, and list them separately as *proposed house rules*. Only
the user can make one a house rule.

**Show the draft before writing or removing anything.** In three parts:

1. **Changes to held claims** (on a re-run): one line each — `id · outcome · statement ·
   why` — with the replacement under it when there is one. Leave out the claims that hold;
   say how many there were.
2. **New claims**: a numbered list, one claim per line — `#n · kind · statement · evidence`.
3. **Proposed house rules.**

Ask the user which to drop or change, and which house rules they agree to. Then apply only
what they agreed to, with their changes.

## 5. Write

Write all agreed claims, new ones and replacements together, in one call, as a JSON array on stdin:

```bash
nimbus context add --json <<'JSON'
[ { "kind": "…", "statement": "…", "evidence": ["…"] },
  { "kind": "…", "statement": "…", "evidence": ["…"], "applies": ["…"] } ]
JSON
```

- The heredoc delimiter is quoted (`'JSON'`), so the shell leaves `$` and backticks alone.
- A refusal comes back as `{"type": "error", "message": …}` and writes nothing. The message
  names the field. Fix that claim and write the whole batch again.
- Success returns `added`: each claim with its `id`. Keep the ids.

Then remove the held claims the user agreed to drop or replace, in one call:

```bash
nimbus context remove <id> <id> --json
```

Write first, then remove, so a failure never leaves the repository knowing less than it did.
If the remove is refused, nothing was removed: show the message, and do not retry around it.

Tell the user what was written, each as `#n · id · statement`, and what was removed.

## 6. Show what reaches a review

```bash
nimbus context recall --json
```

This runs the retrieval a review of the current branch would run, without a model call,
and shows which claims it brings back and why. Tell the user which of the new claims reach
this change. A claim that never reaches any change is not doing anything; a house rule
always does.

## 7. Taking a claim back

If the user says a claim is wrong, now or later, remove it by its id:

```bash
nimbus context remove <id> --json
```

`nimbus context list --json` finds the id when it is not in this conversation. Remove only
the claims the user named. If they want a corrected version, write it as a new claim first,
then remove the old one.

## Example

User: `/nimbus:prime the api package`

1. `nimbus doctor --json`: version 0.3.0, memory ok. `nimbus context list --json`: 0 claims.
2. Read README, `apps/api/package.json`, the auth module, three controllers, the error
   filter; Grep for `throw new HttpException` (41 hits in 17 files, none returning errors);
   `git log` churn puts `apps/api/src/billing/invoice.service.ts` first.
3. Show 14 claims and 1 proposed house rule. The user drops #6 and agrees to the house rule.
4. `nimbus context add --json` with 13 claims and the house rule. Report their ids.
5. `nimbus context recall --json`: 5 of the new claims reach the current branch.

Three months later, the same command again:

1. `nimbus doctor --json`, then `nimbus context list --json`: 14 claims.
2. `git log --oneline <commit>..HEAD -- <paths>` for each: 9 cite files that did not change.
   Re-read the other 5. The error filter moved to `apps/api/src/common/`: one claim **moved**.
   Errors are now returned as `Result` in the billing module: one claim **wrong**.
3. Explore what changed, and find 3 new claims.
4. Show 12 that hold, the 2 changes with a replacement for each, and the 3 new claims. The
   user agrees.
5. `nimbus context add --json` with 5 claims, then `nimbus context remove <id> <id> --json`.
6. `nimbus context recall --json`.
