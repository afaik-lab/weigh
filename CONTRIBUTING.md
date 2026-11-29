# Contributing to Weigh

Thanks for helping. Bug reports, fixes and new ideas are all welcome.

## Before you start

- For a bug, open an issue with the steps to reproduce it.
- For a new feature or a large change, open an issue first so we can agree on the shape before
  you write the code.
- For a security problem, do not open an issue. Follow [SECURITY.md](SECURITY.md).

## Setup

You need [bun](https://bun.sh) for development. The published package runs on node 22 or later.

```bash
bun install
bun test                        # the full suite
bun run typecheck               # tsc --noEmit
bun run build                   # emit dist/
docker compose up -d qdrant     # optional: runs the live Qdrant tests too
```

The Qdrant tests skip themselves when nothing listens on :6333, so the suite passes without it.
They use a fake embedder, so they never call a model or spend anything.

## How the code is written

- Classes with behaviour, rather than modules of free functions.
- One class per file. A subsystem is a directory with an `index.ts`.
- Private methods and fields start with an underscore, such as `_load()`.
- Every new source file starts with the MPL-2.0 notice:

  ```ts
  // This Source Code Form is subject to the terms of the Mozilla Public
  // License, v. 2.0. If a copy of the MPL was not distributed with this
  // file, You can obtain one at https://mozilla.org/MPL/2.0/.
  ```

- Weigh is read-only by construction. A change must not give the model a tool that writes
  files, runs commands or reaches the network.
- Add or update tests for what you change, and keep `bun test` and `bun run typecheck` green.

## Commits

- Write the commit message as one line. Put the reasoning in code comments, where it stays
  next to the code.
- Sign off every commit (see below).

## Sign-off (DCO)

Weigh uses the [Developer Certificate of Origin](https://developercertificate.org) instead of a
contributor license agreement. By signing off a commit, you state that you wrote the change, or
otherwise have the right to submit it under the project's license.

Add the sign-off with `-s`:

```bash
git commit -s -m "fix the coverage floor for empty diffs"
```

This adds a line with your name and email to the commit message:

```
Signed-off-by: Your Name <you@example.com>
```

The name and email must match the commit's author. A check on each pull request looks for it.
If you forgot, sign off the commits on your branch and force-push:

```bash
git rebase --signoff main
git push --force-with-lease
```

## Releasing

Maintainers cut a release from an up-to-date `main`:

```bash
npm version minor               # or patch, major
git push --follow-tags
```

`npm version` bumps `package.json`, copies the version into `.claude-plugin/plugin.json`,
and makes one commit and a `v` tag holding both. The plugin's skills refuse a CLI older than
themselves, so the two versions must move together; `test/version.test.ts` fails if they
don't.

Pushing the tag starts the Release workflow. It waits for the tests to pass on the tagged
commit, publishes to npm, then creates the GitHub release with notes generated from the pull
requests merged since the previous tag. Edit the notes on GitHub afterwards if they need it.

## License

Weigh is licensed under the [Mozilla Public License 2.0](LICENSE). Your contributions are
licensed under the same terms.
