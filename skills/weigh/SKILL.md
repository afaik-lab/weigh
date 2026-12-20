---
name: weigh
description: Run a Weigh code review of the current branch, read its findings back, and record the user's rulings on them ("#2 is intentional, we validate at the edge") through `weigh answer`. Use when the user asks Weigh to review a branch or change, asks what a Weigh review found, or answers, disputes, accepts or dismisses a Weigh finding.
argument-hint: "[review | what you want to say about a finding]"
allowed-tools: Bash(weigh *)
---

# Driving Weigh

Weigh is a read-only code review agent with its own CLI. This skill runs it and records
what the user says about its findings. You are the hands; Weigh keeps the record.

**The one rule.** Talk to Weigh only through the `weigh` command. Never read or write
anything under `~/.weigh`, its ledger files, or its memory store, even to "just check".
If something you need cannot be done with a Weigh command, stop and tell the user what is
missing. Do not work around it.

**Not this skill's job.** Writing repository claims (`weigh context add`) belongs to
`/weigh:prime` (a whole repository) and `/weigh:claim` (one fact). Never run
`weigh context add`, `context remove`, `context clear`, `memory clear`, or anything with
`--yes`. If the user tells you something about the repository that is not a ruling on a
finding ("weigh should know refunds go through RefundService"), hand it to `/weigh:claim`.

## Settings

These come from the plugin's settings. An empty value, or one that still reads like
`${user_config.…}`, means "not set": leave that flag out.

- Repository: `${user_config.repo}` → pass as `--repo <path>` on every command when set.
  Otherwise Weigh uses the working directory.
- Identity: `${user_config.user}` → pass as `-u <name>` on `review` and `answer` when set.
- Memory backend: `${user_config.memory_backend}` → pass as `--memory-backend <b>` on
  `review` and `answer` when set.

## 1. Check Weigh first

Run this once per session, before anything else:

```bash
weigh doctor --json
```

- **`command not found`**: Weigh is not installed. Tell the user to install it with
  `npm install -g @afaik-lab/weigh`. If `weigh` is still not found after that, npm's global
  `bin` directory (`$(npm prefix -g)/bin`) is not on `PATH`. Stop.
- **`version` is older than 0.6.2 (this skill's version)**, or the field is missing: the CLI
  is older than this skill and may lack a command it uses. Tell the user to update it with
  `npm install -g @afaik-lab/weigh@latest`. Stop.
- **`version` is `unknown`**: Weigh could not read its own version, so it cannot be
  checked. Show the `weigh` check's `fix` and stop.
- **A check with `"status": "fail"`**: show its `detail` and `fix`. An `auth` failure blocks a
  review; others may not. Say which, and stop only if the review cannot run.
- Warnings (`memory`, `linear`, `models`) do not block anything. Mention them only if asked.

## 2. Run a review

```bash
weigh review --json --no-progress [--base <ref>] [--refute]
```

- A review takes minutes, sometimes more than ten. Run it with the longest timeout the Bash
  tool allows, or in the background. Do not start a second review while one is running.
- Add `--base <ref>` only if the user named what to compare against. Add `--refute` only if
  they asked for a second opinion; it roughly doubles the cost.
- Add `--fresh` only if the user asks to review the whole branch from scratch.
- Exit code 1 with a record means the review stopped early (a cost or step ceiling). Say so
  and show what it did find. It is not a clean result.

What stdout holds, one JSON object:

- **`{"type": "error", "message": …}`**: show the message. Do not retry with other flags
  unless the message says what to change.
- **`{"unchanged": {"review": …, "headSha": …}}`**: nothing changed since the last review,
  and nobody has ruled one of its findings `intentional` or `incorrect` since. Its findings
  still stand. With `rulings`, the run was `--uncommitted`: someone did, and a run without
  that flag re-reviews. With `silenced`, that many were ruled `wont-fix` or `out-of-scope`
  since: they drop out at the next review that runs, once there is a new commit. Say so, do not re-run, and read that review with
  `weigh show <review> --json` (section 3) if the user wants its findings.
- **A review record**, with:
  - `id`: the review's name. Keep it — every `answer` about this review passes it.
  - `verdict.level`: `approve`, `needs_work` or `block`.
  - `summary`.
  - `findings`: in report order. **Finding `#n` is `findings[n-1]`.** Each has `id` (its
    fingerprint, 16 hex characters), `severity`, `title`, `path`, `line`, `body`,
    `confidence` and maybe `suggestion`.
  - `suppressed`: findings taken out, each with its `ground` and `reason`.
  - `coverage`: `opened` and `unopened` files.
  - `reconciled` (on a second review of a branch): `outcomes` say what happened to each
    earlier finding (`open`, `fixed`, `superseded`, `unverified`, `answered`, with a `reason`), and `new`
    lists the fingerprints reported for the first time.

Show the user: the verdict, then each finding as `#n · severity · title · path:line`,
then anything suppressed and anything unopened. Keep the numbers exactly as Weigh gave
them. Do not re-rank, merge, or drop findings, and do not add findings of your own.

## 3. Record what the user says about a finding

When the user rules on a finding, turn their words into one `weigh answer` call. Weigh
does not call a model here; its grammar reads the message.

```bash
weigh answer '<fingerprint> <label phrase>, <their reason>' --review <id> --json
```

- **Name the finding by its fingerprint**, looked up from the number the user used in the
  review you showed them. Fingerprints do not depend on numbering, so the ruling cannot
  land on the wrong finding. Always pass `--review <id>` too.
- **No review in this conversation?** The user is reading one they ran themselves. Read
  it back instead of guessing:

  ```bash
  weigh show --json            # the last review of this branch
  weigh show <review> --json   # a review they named by its id
  ```

  It prints the same record `review --json` does, so `#n` is `findings[n-1]` there too.
  Look the number up, tell the user which finding it is (`#n · title · path:line`) and that
  it comes from review `<id>`, and if that does not fit what they said about it, ask before
  recording. Then answer by fingerprint with `--review <id>`, as above. Do not run a new
  review just to get numbers: that renumbers the findings under the user.
- **Quote with single quotes**, so the shell leaves `#`, `$` and backticks alone. If their
  words contain a single quote, write it as `'\''`.
- **Exactly one label per finding.** Pick the one that matches what the user meant and use
  its phrase as written:

  | User means | Phrase | Needs |
  |---|---|---|
  | The review misread the code | `incorrect` | a reason **and** a citation (`path` or `path:line`) |
  | Deliberate; how this repo does it | `intentional` | a reason |
  | A real defect, deprioritised | `wont-fix` | nothing |
  | Real, but not this change | `out-of-scope` | nothing |
  | The finding is right | `confirmed` | nothing |

- **Keep the user's own reason**, lightly trimmed, not rewritten. For `incorrect` and
  `intentional`, Weigh teaches that reason to every later review of the repository.
- **Write the label by its name** (`wont-fix`, not "won't fix") right after the finding.
  That copy is the one Weigh takes out; the user's sentence stays whole, so "real bug but
  we won't fix it here" is fine as the reason.
- **Keep other labels' words out of the reason.** Weigh reads words like *wrong,
  mistaken, correct, valid, agree, intended, deliberate, on purpose, won't fix, out of
  scope* as labels wherever they appear. A reason that names a *different* label from the
  one you chose is refused as two rulings. Rephrase only those words; keep the rest of
  what they said.
- **If the reason is only true of this branch** ("we're deleting this file next week"),
  add `--no-promote` so nothing is taught.
- **Ask instead of guessing** when the label is unclear. "That's fine" could be
  `intentional` or `wont-fix`, and they do different things: one disputes the finding, the
  other concedes it. A wrong label silences a finding or fails to.
- If they rule on several findings at once, put them in one message, each fingerprint
  followed by its own words: `'<fp1> is intentional, …. <fp2> wont-fix, …'`. Weigh records
  all of them or none.
- **Changing a ruling** is ruling again on the same finding. The later ruling is the one in
  force; the earlier one stays in the record (`corrections list --all`).
- `incorrect` with no citation is refused. Ask the user where the code shows it, or offer
  to look and propose a `path:line` for them to confirm.

The JSON reply has `recorded` (the rulings written) and `promoted` (claims taught to the
repository). Tell the user what was recorded and, if anything, what was taught. A refusal
comes back as `{"type": "error", "message": …}`: show it and fix the message, do not
switch labels to get past it.

## 4. Read back, and run it again

- **What is in force:** `weigh corrections list --json` lists the rulings that apply to this
  branch. `--all` shows every ruling ever made, including replaced ones.
- **Sharing rulings:** when the user asks to export or share their rulings, run
  `weigh corrections export --out ~/weigh-rulings.json --json`. It sends nothing. The path is
  outside the repository, so the file is not committed by mistake; use another one if they
  name it. Add `--all-repos` for every repository they have ruled in, and `--include-code`
  only if they ask for the code. If the file exists the command refuses, since they may have
  edited it: never pass `-y`, and offer `--out <file>` with another name instead. Tell them
  the path, how many rulings it holds (`count`), and any `notes`. Never send, upload or
  attach the file yourself: they read it first and send it if they choose.
- **Run it again:** the next `weigh review` on the same branch continues from the last one.
  It reviews only what changed since, carries open findings forward, and applies the
  rulings. With no new commits but an `intentional` or `incorrect` ruling on one of its
  findings since, it re-reviews the same commit:
  it rules on the last findings in the light of those rulings, and may mark one `answered`.
  New findings are rare there; what it held back is in `suppressed` with ground `rereview`. Show the user `reconciled.outcomes` beside the new findings, so they can see
  what was fixed, what still stands, and what their rulings removed (in `suppressed` with
  ground `answered`).

## Example

User: "review this branch, then tell it #2 is intentional, we validate at the edge in
src/api/dto.ts"

1. `weigh doctor --json`: version and auth OK.
2. `weigh review --json --no-progress`: record `2026-…-a053`, finding #2 has
   `id` `6c349617bd72d368`.
3. `weigh answer '6c349617bd72d368 is intentional, we validate at the edge in src/api/dto.ts' --review 2026-…-a053 --json`
4. Report: one ruling recorded on #2, and the claim it taught.
