# Security policy

## Reporting a vulnerability

Please report security problems privately, not in a public issue.

Use GitHub's private reporting: open
[a new security advisory](https://github.com/afaik-lab/weigh/security/advisories/new) on this
repository. Only the maintainers can see it.

Include what you found, how to reproduce it, and which version you used. You will get a reply
within 7 days. Once a fix is released, we credit you in the advisory unless you ask us not to.

## Supported versions

Fixes go into the latest release only. Upgrade to it before you report a problem.

## What counts

Weigh reviews code that other people wrote, so it treats the repository it reads as untrusted.
These are in scope:

- Any way to make a review write files, run commands or reach the network. Weigh is read-only
  by construction, so this is always a bug.
- A repository's own files changing Weigh's configuration in ways the
  [configuration docs](docs/configuration.md#a-shared-config-for-the-repository) say they cannot,
  such as repointing memory endpoints.
- Secrets from the environment or the reviewed repository ending up in memory, in stored
  reviews or in output where they should not be.

Out of scope: a reviewed repository steering the content of the findings themselves. A review
is only advice, and prompt injection into findings cannot be fully prevented.
