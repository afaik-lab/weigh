import type { AgentConfig } from './config.js';
import { collectDiff } from './diff.js';
import { Claim, Knowledge, Recall } from './knowledge/index.js';
import { createMemoryStore } from './memory/index.js';
import { Scope } from './memory/scope.js';
import { resolveTarget } from './target.js';

export const CONTEXT_VERBS = ['add', 'list', 'search', 'recall', 'remove', 'clear'] as const;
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
  /** JSON for `add`, read from stdin by the caller. */
  input?: string;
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
      const written = await knowledge.add(claims, scope);
      emit({ scope: scope.toString(), added: written.map((c) => c.toJSON()) }, () =>
        `Remembered ${written.length} claim${written.length === 1 ? '' : 's'} about ${scope}.`,
      );
      return 0;
    }

    case 'list': {
      const claims = await knowledge.list(scope, options.limit);
      emit({ scope: scope.toString(), claims: claims.map((c) => c.toJSON()), count: claims.length }, () =>
        render(claims, scope.toString()),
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

function render(claims: Claim[], scope: string): string {
  if (claims.length === 0) return `Nothing remembered about ${scope}.`;
  return claims.map((c) => c.describe()).join('\n');
}

