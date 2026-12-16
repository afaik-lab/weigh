# Driving it from Claude Code

This repository is also a Claude Code plugin, and its own marketplace. The plugin's `weigh`
skill runs a review, shows you the findings, and turns what you say about one into a
`weigh answer`, so a conversation like this needs no command typed by hand:

> review this branch, then tell it #2 is intentional, we validate at the edge

A review you ran yourself in a terminal works too. The skill reads it back with `weigh show`
and tells you which finding your `#2` is before it records anything, so nothing is re-run.

Ask it to export your rulings and it runs `weigh corrections export`, which writes them to a
file you can read and then choose to send. The skill sends nothing.

```bash
claude plugin marketplace add afaik-lab/weigh   # or the path of a checkout
claude plugin install weigh@afaik-lab
```

The skill is `/weigh` (in full, `/weigh:weigh`), and Claude also picks it up when you ask for
a Weigh review. It does not install Weigh: the CLI stays a separate install (`npm install -g @afaik-lab/weigh`),
and the skill opens with `weigh doctor --json`, refusing a CLI older than itself. The two
live in one repository so they move in one commit — which is why `plugin.json` and each
skill's check carry the package's version. `npm version` writes all of them, and a test holds
them equal. A release that adds a command a skill names
has to bump that version, or the check cannot see the gap.

## Where it runs

The plugin works wherever Claude Code runs on your own machine: the terminal, and the Code
tab of the Claude desktop app, which reads the same `~/.claude` as the terminal. Installing it
once with the commands above covers both. The app's plugin list does not show it, because that
list holds only what you added in the app; `/weigh` is there all the same. If you add it in the
app too, the app's copy wins.

It does not work in the desktop app's Chat or Cowork. Those keep a separate plugin list on
your claude.ai account, so the commands above do not reach them. Adding the marketplace there
does install the skills, but they run their commands in a Linux sandbox, not on your machine.
The sandbox cannot run your `weigh`, has none of your credentials, cannot reach a
self-hosted memory backend, and starts empty in every chat. A ruling made there would never
reach your own `~/.weigh`.

Cloud sessions of the Code tab do not load plugins at all.

## Updating

Update the CLI first, then the plugin. Each skill refuses a CLI older than itself, so with
the other order the skills stop at their first step and ask you to update the CLI.

```bash
npm install -g @afaik-lab/weigh@latest
claude plugin update weigh@afaik-lab
```

`claude plugin update` refreshes the marketplace before it looks for a new version, so you do
not need `claude plugin marketplace update` first. Run `/reload-plugins` in an open session, or
start a new one, to load the new version. The update reaches the desktop Code tab too, since it
reads the same `~/.claude`.

Claude Code does not update this plugin on its own. Auto-update is off by default for every
marketplace outside Anthropic's own. To turn it on, open `/plugin`, go to the Marketplaces tab,
pick `afaik-lab`, and switch auto-update on. That keeps the plugin current, not the CLI; the CLI
still needs the `npm install` above.

If you added the marketplace from a checkout's path rather than `afaik-lab/weigh`, the plugin
only moves when that checkout does. Pull it before you update.

## Priming a repository

The plugin's second skill, `/weigh:prime`, writes what Weigh should know about a repository
before it reviews a change there. It explores the repository read-only — docs, manifests,
lint and CI config, typical modules, and `git log` for where the churn and the fixes are —
and drafts 10 to 25 [claims](context.md), each citing the lines it read. It shows
you the draft and writes only what you agree to, through `weigh context add`. Then it runs
`weigh context recall` so you can see which claims reach the current branch.

```text
/weigh:prime                    # the whole repository
/weigh:prime the api package    # one part of it
```

Three things keep a wrong claim from spreading:

- It only runs when you type it. Claude does not start it on its own, because what it writes
  outlasts the conversation.
- It never makes a rule of the house (`applies: ["*"]`, read by every review) on its own
  evidence. It proposes those separately, and only your yes makes one.
- A claim you disagree with later is one `weigh context remove <id>` away, and the skill
  does that when you tell it which.

Run it again later to improve what it wrote. A second run checks the claims already held
before it explores, but only the ones worth reading again: `weigh context list --stale`
([keeping claims current](context.md#keeping-claims-current)) names the claims whose cited files changed, at most 30 a
run. It sorts each into *holds*, *moved* (still true, new evidence), *wrong* or *duplicate*,
and shows the changes beside any new claims. Nothing is written, removed or confirmed until
you agree. It writes replacements before removing the old claims, so a failure never leaves
the repository knowing less, and confirms the ones that hold so the next run skips them. It
never rewords a claim a person wrote through `weigh answer`; it can only propose removing
one.

It needs a Weigh CLI at least as new as the plugin, and working memory; it checks both with `weigh doctor` first.

## Adding one claim

For a single fact, priming is too much. `/weigh:claim` writes one claim:

```text
/weigh:claim refunds never call Stripe directly, they go through RefundService
```

Your sentence is not the evidence. The skill finds where it is true in the code, counting the
counter-examples before it calls something a convention, and says so if the code disagrees.
It searches the claims already held, so a fact Weigh knows is not written twice, and shows
you the one claim it drafted — statement, the lines it cites, the files it applies to. It
writes only on your yes, and gives you the id that `weigh context remove` takes back.

Unlike priming, Claude may start this one itself. When the conversation turns up a fact a
reviewer reading only a diff would get wrong — you explain why odd-looking code is deliberate,
or correct which module owns something — Claude offers it as a claim at a natural pause, and
asks before writing. A ruling on a finding is not this: `weigh answer` already turns its
reason into a claim, so `/weigh` handles those.

## Plugin settings

On enable the plugin asks for three optional settings — a default repository, your `-u`
identity, and a memory backend — so no skill carries a path from anyone's machine.
`claude plugin configure weigh` changes them later.

Every skill talks to Weigh only through the CLI: never `~/.weigh`, the ledger, or the store.
Anything a skill needs that the CLI cannot do is a change to Weigh, not a workaround in the skill.
