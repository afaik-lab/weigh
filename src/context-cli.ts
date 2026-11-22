// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { AgentConfig } from './config.js';
import { collectDiff } from './diff.js';
import { Claim, Knowledge, Novelty, Recall, Staleness, type Skipped, type StaleClaim } from './knowledge/index.js';
import { createMemoryStore } from './memory/index.js';
import { Scope } from './memory/scope.js';
import { resolveTarget } from './target.js';

export const CONTEXT_VERBS = ['add', 'list', 'search', 'recall', 'remove', 'confirm', 'clear'] as const;
export type ContextVerb = (typeof CONTEXT_VERBS)[number];

export function isContextVerb(value: string | undefined): value is ContextVerb {
  return CONTEXT_VERBS.includes(value as ContextVerb);
}

export interface ContextCommandOptions {
  json: boolean;
  /** Which repository the claims are about. Default: the working directory. */
  repo?: string;
  limit?: number;
  /** For `recall`: the ref to compare against, as `nimbus review` takes it. */
  base?: string;
  /** For `recall`: recall against the working tree rather than against HEAD. */
  uncommitted?: boolean;
  yes: boolean;
  /** For `list`: only claims whose cited files changed since they last held. */
  stale?: boolean;
  /** For `list`: only claims about this path, relative to the repository root. */
  path?: string;
  /** JSON for `add`, read from stdin by the caller. */
  input?: string;
  /** For `add`: write only the claims the repository does not hold yet. */
  ifNew?: boolean;
}

/**
 * `nimbus context <verb>` — what nimbus knows about a repository.
 *
 * The seam between two agents. A priming skill explores an unfamiliar
 * repository and writes what it finds through this command rather than into the
 * store directly: one writer, one schema, one place where a malformed claim is
 * refused. It is also how a human corrects or clears what was written, which
 * matters more than it sounds — knowledge you cannot read back is a liability
 * rather than an asset.
 */
export async function runContextCommand(
  verb: ContextVerb,
  args: string[],
  config: AgentConfig,
  options: ContextCommandOptions,
): Promise<number> {
  const target = resolveTarget({ ...(options.repo && { repo: options.repo }) });
  const scope = Scope.repo(target.root);
  const knowledge = new Knowledge(createMemoryStore(config.memory), config);

  const emit = (payload: unknown, text: () => string) => {
    if (options.json) process.stdout.write(JSON.stringify(payload) + '\n');
    else process.stdout.write(text() + '\n');
  };
  const fail = (message: string) => {
    if (options.json) process.stdout.write(JSON.stringify({ type: 'error', message }) + '\n');
    else process.stderr.write(`Error: ${message}\n`);
    return 1;
  };

  // A command about the store cannot degrade quietly the way a review can: an
  // empty list from a backend that is down reads as "nothing is remembered".
  if (!knowledge.enabled) return fail(`Memory is unavailable: ${knowledge.reason}`);

  switch (verb) {
    case 'add': {
      const text = (options.input ?? '').trim();
      if (!text) {
        return fail('nimbus context add reads JSON on stdin — one claim, or an array of them.');
      }
      let data: unknown;
      try {
        data = JSON.parse(text);
      } catch (err: any) {
        return fail(`stdin is not JSON (${err?.message ?? err})`);
      }
      let claims: Claim[];
      try {
        const now = new Date();
        claims = (Array.isArray(data) ? data : [data]).map((one) => Claim.parse(one, now, target.head ?? undefined));
      } catch (err: any) {
        return fail(err?.message ?? String(err));
      }
      // Sifted before anything is written, so a store that fails the check
      // writes nothing rather than whatever came before the failure.
      let skipped: Skipped[] = [];
      if (options.ifNew) {
        try {
          ({ fresh: claims, skipped } = await new Novelty(knowledge, config.knowledge.similar).sift(claims, scope));
        } catch (err: any) {
          return fail(`Nothing written: could not check what is already held (${err?.message ?? err}).`);
        }
      }
      const written = await knowledge.add(claims, scope);
      emit(
        {
          scope: scope.toString(),
          added: written.map((c) => c.toJSON()),
          ...(options.ifNew && {
            skipped: skipped.map((one) => ({
              claim: one.claim.toJSON(),
              reason: one.reason,
              match: one.match.toJSON(),
            })),
          }),
        },
        () =>
          [
            `Remembered ${written.length} claim${written.length === 1 ? '' : 's'} about ${scope}.`,
            ...(skipped.length ? [`Skipped ${skipped.length}:`, ...skipped.map(describeSkip)] : []),
          ].join('\n'),
      );
      return 0;
    }

    case 'list': {
      if (!options.stale && options.path === undefined) {
        const claims = await knowledge.list(scope, options.limit);
        emit({ scope: scope.toString(), claims: claims.map((c) => c.toJSON()), count: claims.length }, () =>
          render(claims, scope.toString()),
        );
        return 0;
      }

      // Filtered here rather than by the store, which can narrow by scope and
      // nothing finer. Everything is read, and only what matches is printed:
      // a refresh over a large repository needs the store to stay out of the
      // model's context, not out of this process. `--limit` caps what is
      // printed, and `matched` says how many there were, so a caller working
      // through them in batches knows when it is done.
      let claims = await knowledge.list(scope);
      const checked = claims.length;
      if (options.path !== undefined) claims = claims.filter((claim) => claim.touches(options.path!));
      const stale: StaleClaim[] | undefined = options.stale ? new Staleness(target.root).check(claims) : undefined;
      const matched = stale ? stale.map((one) => one.claim) : claims;
      const shown = options.limit !== undefined ? matched.slice(0, options.limit) : matched;
      const why = new Map(stale?.map((one) => [one.claim, one]));
      emit(
        {
          scope: scope.toString(),
          ...(options.path !== undefined && { path: options.path }),
          ...(options.stale && { stale: true }),
          claims: shown.map((claim) => {
            const reason = why.get(claim);
            return { ...claim.toJSON(), ...(reason && { stale: { reason: reason.reason, changed: reason.changed } }) };
          }),
          count: shown.length,
          matched: matched.length,
          checked,
        },
        () => {
          const head = `${matched.length} of ${checked} claim${checked === 1 ? '' : 's'}${
            options.path !== undefined ? ` about ${options.path}` : ''
          }${options.stale ? ' worth reading again' : ''}${shown.length < matched.length ? `, first ${shown.length} shown` : ''}.`;
          if (shown.length === 0) return head;
          const lines = shown.map((claim) => {
            const reason = why.get(claim);
            return reason ? `${claim.describe()}\n  stale: ${Staleness.describe(reason)}` : claim.describe();
          });
          return [head, '', ...lines].join('\n');
        },
      );
      return 0;
    }

    case 'search': {
      const query = args.join(' ').trim();
      if (!query) return fail('nimbus context search needs a query.');
      const claims = await knowledge.search(query, scope, {
        ...(options.limit !== undefined && { topK: options.limit }),
      });
      emit(
        { scope: scope.toString(), query, claims: claims.map((c) => c.toJSON()), count: claims.length },
        () => render(claims, scope.toString()),
      );
      return 0;
    }

    // The calibration view. Every number the retrieval is tuned by is a guess
    // until it has been read against real claims and a real change, so this
    // runs the retrieval a review would run and prints what each mechanism
    // brought back, scores included, without spending a model call.
    case 'recall': {
      let files;
      try {
        files = collectDiff({
          root: target.root,
          ...(options.base && { base: options.base }),
          includeUncommitted: Boolean(options.uncommitted),
        }).files;
      } catch (err: any) {
        return fail(err?.message ?? String(err));
      }

      const recalled = await new Recall(knowledge, config.knowledge, (message) =>
        process.stderr.write(`Warning: ${message}\n`),
      ).for({ target: target.root, branch: target.branch, files });

      emit({ scope: scope.toString(), files: files.length, ...recalled.toJSON() }, () =>
        [
          `${files.length} changed file(s) · ${recalled.describe()}`,
          '',
          recalled.explain(),
          '',
          '── as the review will read it ──',
          '',
          recalled.render() || '(nothing)',
        ].join('\n'),
      );
      return 0;
    }

    // The narrow way back. `clear` takes the whole repository, so before this
    // one wrong claim cost every right one beside it. No --yes: an id is a
    // deliberate pointer at one claim, and what was removed is printed whole,
    // in the shape `context add` reads, so a mistake here is one pipe from
    // undone.
    case 'remove': {
      if (args.length === 0) {
        return fail('nimbus context remove needs the id of a claim. nimbus context list prints them.');
      }
      let removed: Claim[];
      try {
        removed = await knowledge.remove(args, scope);
      } catch (err: any) {
        return fail(err?.message ?? String(err));
      }
      emit({ scope: scope.toString(), removed: removed.map((c) => c.toJSON()) }, () =>
        [`Removed ${removed.length} claim${removed.length === 1 ? '' : 's'} about ${scope}:`, render(removed, scope.toString())].join('\n'),
      );
      return 0;
    }

    // The other half of a refresh. A claim read again and found to hold is
    // stamped with the commit it was read at, so `list --stale` stops offering
    // it until its files change again. Without this, a refresh working in
    // batches would be handed the same claims every time.
    case 'confirm': {
      if (args.length === 0) {
        return fail('nimbus context confirm needs the id of a claim. nimbus context list --stale prints them.');
      }
      if (!target.head) return fail('This repository has no commits, so there is nothing to confirm a claim against.');
      // A stamp names a commit. A claim whose files have uncommitted edits was
      // read in a state no commit holds, so stamping it would name code nobody
      // read, and `list --stale` would keep offering it anyway.
      const uncommitted = new Staleness(target.root).uncommitted();
      const check = (claim: Claim) => {
        const dirty = claim.cites.filter((path) => uncommitted.has(path));
        return dirty.length
          ? `cites files with uncommitted changes (${dirty.join(', ')}); commit them, then confirm`
          : undefined;
      };
      let confirmed: Claim[];
      try {
        confirmed = await knowledge.confirm(args, scope, { commit: target.head, check });
      } catch (err: any) {
        return fail(err?.message ?? String(err));
      }
      emit({ scope: scope.toString(), commit: target.head, confirmed: confirmed.map((c) => c.toJSON()) }, () =>
        `Confirmed ${confirmed.length} claim${confirmed.length === 1 ? '' : 's'} about ${scope} at ${target.head!.slice(0, 7)}.`,
      );
      return 0;
    }

    case 'clear': {
      // Irreversible, and it takes a repository's whole memory with it —
      // including anything the prompt path wrote under the same scope.
      if (!options.yes) {
        process.stderr.write(
          `Refusing to clear what nimbus knows about ${scope} without --yes.\n` +
            `Read it first with: nimbus context list${options.repo ? ` --repo ${options.repo}` : ''}\n`,
        );
        return 1;
      }
      const removed = await knowledge.clear(scope);
      emit({ scope: scope.toString(), cleared: removed }, () =>
        `Cleared ${removed} record${removed === 1 ? '' : 's'} for ${scope}.`,
      );
      return 0;
    }
  }
}

function describeSkip(one: Skipped): string {
  const match = one.match.id ? `${one.match.id}` : `"${one.match.statement}"`;
  const why =
    one.reason === 'held'
      ? `already held as ${match}`
      : one.reason === 'repeated'
        ? 'repeated earlier in this batch'
        : `close to ${match} (similarity ${(one.match.similarity ?? one.match.score)?.toFixed(3) ?? '?'}): "${one.match.statement}"`;
  return `• ${one.claim.statement}\n  ${why}`;
}

function render(claims: Claim[], scope: string): string {
  if (claims.length === 0) return `Nothing remembered about ${scope}.`;
  return claims.map((c) => c.describe()).join('\n');
}

