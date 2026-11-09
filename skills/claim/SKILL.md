---
name: claim
description: Write one fact about this repository into nimbus's memory, so later nimbus reviews know it — who owns what, a deliberate pattern that looks like a defect, an invariant, a file that keeps breaking, what a name means here. Checked against the code first and written through `nimbus context add`, only after the user approves the exact claim. Use when the user asks nimbus to remember or know something about the repository ("tell nimbus that…", "nimbus should know…"). Also offer it yourself when the conversation turns up such a fact that a reviewer reading only a diff would get wrong — but always ask before writing. Not for answering a finding (that is /nimbus) or for priming a whole repository (/nimbus:prime).
argument-hint: "[the fact, e.g. \"all payment calls go through PaymentGateway\"]"
allowed-tools: Bash(nimbus *), Bash(git log *), Read, Grep, Glob
---

# One claim for nimbus

nimbus reviews a change by reading its diff, and recalls **claims** — short, cited facts about
the repository — before it looks. This skill writes one claim. `/nimbus:prime` explores a
whole repository; this is for the single fact that came up now.

**Nothing is written without a yes.** A claim is shown to every later review of the files it
matches, long after this conversation. So the user sees the exact claim — statement,
evidence, the files it applies to — and agrees to it before `nimbus context add` runs.
Silence, or a yes to something else, is not a yes.

**The one rule.** Read the repository with Read, Grep, Glob and `git log`. Talk to nimbus only
through the `nimbus` command. Never read or write anything under `~/.nimbus` or its memory
store. If something you need cannot be done with a nimbus command, stop and tell the user
what is missing.

**Read every reply.** Never redirect, discard or truncate a `nimbus` command's output.

**Not this skill's job.**

- A ruling on a finding ("#2 is intentional, we validate at the edge") goes through `/nimbus`
  and `nimbus answer`, which turns the reason into a claim itself. Writing it here as well
  would store it twice.
- Several claims, or "what should nimbus know about this package": that is `/nimbus:prime`.
- Never run `nimbus review`, `nimbus answer`, `context clear`, `memory clear`, or anything with
  `--yes`. Never edit a file in the repository.

## When to offer one yourself

You may start this skill without being asked, when the conversation turns up a fact that:

- is true of the repository, not of the change being worked on;
- a reviewer reading only a diff would get wrong — flag a deliberate pattern as a defect,
  miss a broken invariant, put code in the wrong place;
- is not already enforced by a tool (a lint rule, a type, a test that fails), since nimbus
  does not need telling what CI already catches;
- you can point at in the code.

Typical moments: the user explains why some odd-looking code is deliberate, or corrects you
about which module owns something, or you find an invariant the hard way while fixing a bug.

Then, at a natural pause — never in the middle of a task the user is waiting on — do steps
1 to 3, and offer the claim in step 4 with one line on why you think nimbus should know it.
Offer at most one claim at a time, and do not offer again something the user turned down.

## Settings

These come from the plugin's settings. An empty value, or one that still reads like
`${user_config.…}`, means "not set": leave that flag out.

- Repository: `${user_config.repo}` → pass `--repo <path>` on every `nimbus context` command
  when set. Otherwise use the working directory.
- Memory backend: `${user_config.memory_backend}` → pass as `--memory-backend <b>` on every
  `nimbus` command when set.

## 1. Check nimbus

```bash
nimbus doctor --json
```

- **`command not found`**: nimbus is not installed. Tell the user to install it from a nimbus
  checkout with `bun install && bun run build && bun link`. Stop.
- **`version` older than 0.5.0**, missing, or `unknown`: tell the user to update nimbus. Stop.
- **A memory check not `ok`** (`memory`, `qdrant`, `ollama`, `embedder`, whichever appear):
  claims live in nimbus's memory. Show the check's `detail` and `fix`. Stop.

Once per conversation is enough.

## 2. Check the fact against the code

The user's sentence is not evidence; the code is. Find where it is true:

- Read the place it is about, and Grep for the pattern across the area it would govern.
- **Count before calling it a convention.** "Errors are returned, not thrown" needs the
  counter-examples looked at. If some files do it the other way, the claim must say where it
  holds — a narrower `applies` — or it is not a convention.
- A **hotspot** needs its history: `git log --since="1 year ago" --format= --name-only -- <path>`.

If the code contradicts the fact, say so and show the lines. Do not write it. If a narrower
version is true ("in `apps/api`, …"), offer that instead. If nothing in the repository shows
it — a team habit that lives in people's heads — say that nimbus only keeps claims it can cite,
and suggest writing it into the README or CONTRIBUTING first.

## 3. Check nimbus does not already know it

```bash
nimbus context search '<the statement>' --limit 3 --json
```

- **One says the same thing**, even worded differently: tell the user, show its id, and stop.
  Nothing to write.
- **One says something close but wrong or out of date**: offer a replacement — write the new
  claim, then remove the old one by its id, both only with the user's yes.

## 4. Show the claim, and ask

Draft exactly one claim:

```json
{ "kind": "convention",
  "statement": "Controllers throw HttpException subclasses; none return error objects",
  "evidence": ["apps/api/src/orders/orders.controller.ts:40-58", "apps/api/src/common/http-error.filter.ts:1-30"],
  "applies": ["apps/api/src/**/*.controller.ts"],
  "confidence": 0.85 }
```

- **`kind`**: `architecture` (who owns what, which way calls go), `convention` (a deliberate,
  consistent way this repository does something), `invariant` (must always hold, breaks things
  when it does not), `hotspot` (changes often, breaks often), `glossary` (what a name means here).
- **`statement`**: one sentence, about the repository rather than a change, saying what a
  reviewer should expect or check. Keep the user's own words where they are precise.
- **`evidence`** (required): `path` or `path:12-40`, only lines you read in step 2.
- **`applies`**: globs for the files it governs, as narrow as is true. Leave it out when no
  glob fits; the claim is then found by similarity to the changed code.
- **`confidence`**: 0.9 when you read it stated or enforced, 0.7 when you saw it consistently.
  Below 0.6, do not offer it.

Show it to the user in plain words — the statement, the files it cites, the files it applies
to — and ask whether to write it. Say what you checked: "Grep finds 41 throws in 17
controllers and no returned errors."

**House rules.** `applies: ["*"]` puts a claim into every review of the repository. Never draft
one on your own. If the user asks for one, say that every review will read it, and write it
only on a yes to exactly that.

If the user changes the claim, show it again before writing. If they say no, drop it.

## 5. Write it

Only after the user's yes, in one call, with `--if-new` so a claim step 3 missed is still
not written twice:

```bash
nimbus context add --if-new --json <<'JSON'
[ { "kind": "…", "statement": "…", "evidence": ["…"], "applies": ["…"], "confidence": 0.85 } ]
JSON
```

- The heredoc delimiter is quoted (`'JSON'`), so the shell leaves `$` and backticks alone.
- A refusal comes back as `{"type": "error", "message": …}` and writes nothing. The message
  names the field. Fix it, show the user what changed, and write it again.
- Success returns `added`, with the claim's `id`.
- If it comes back in `skipped` instead, nothing was written. `held`: nimbus already has that
  sentence, as `match.id`; tell the user. `similar`: show the user the held claim's sentence
  and id beside theirs, and ask whether it is the same fact. If it is not, write theirs again
  without `--if-new`.

A **replacement** (step 3) is written without `--if-new`: it is meant to read like the claim it
replaces, so the check would hold it back. Remove the old claim only after the write succeeded:

```bash
nimbus context remove <old id> --json
```

Then tell the user, in one line, what was written and its id, and that
`nimbus context remove <id>` takes it back.

## Examples

User: `/nimbus:claim refunds never call Stripe directly, they go through RefundService`

1. `nimbus doctor --json`: 0.5.0, memory ok.
2. Grep for `stripe.refunds` finds one call, in `src/billing/refund.service.ts:22`, and
   `RefundService` is used by both refund controllers.
3. `nimbus context search 'refunds go through RefundService' --limit 3 --json`: nothing close.
4. Show: invariant · "Refunds reach Stripe only through RefundService; nothing else calls
   stripe.refunds" · cites `refund.service.ts:15-40` and the two controllers · applies
   `src/billing/**`. The user says yes.
5. `nimbus context add --if-new --json`, then: "Written as 7c1e…; `nimbus context remove 7c1e…` takes it back."

Mid-task, unprompted: the user explains that `legacy/` imports from `core/` on purpose, and
that nothing new may import from `legacy/`. You finish the fix they asked for, then: "nimbus
would flag a new import from `legacy/` only if it knew this — want me to add it as a claim?"
followed by the drafted claim. They say no; you drop it and do not offer it again.
