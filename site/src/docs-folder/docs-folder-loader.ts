// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { readdir, readFile } from 'node:fs/promises';
import { basename, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Loader, LoaderContext } from 'astro/loaders';
import { DocsPage } from './docs-page';

// Loads the repository's docs/ folder into the site's docs collection under /docs/, after
// the pages that live in the site itself. docs/ stays the one place the docs are written.
// Loader is a union over how a schema is given, which a class cannot implement; this one
// gives none, so it implements the members every loader has.
export class DocsFolderLoader implements Pick<Loader, 'name' | 'load'> {
  readonly name = 'weigh-docs-folder';

  constructor(
    private readonly _site: Loader,
    private readonly _dir: URL,
  ) {}

  // Astro calls load detached from the loader, so it is bound here.
  readonly load = async (context: LoaderContext): Promise<void> => {
    // The site's own loader drops entries it did not load, so it runs first.
    await this._site.load(context);
    const dir = fileURLToPath(this._dir);
    for (const file of await readdir(dir)) {
      if (file.endsWith('.md')) await this._loadFile(context, `${dir}/${file}`);
    }
    context.watcher?.add(dir);
    context.watcher?.on('all', (event, path) => {
      if (!path.startsWith(dir) || !path.endsWith('.md')) return;
      if (event === 'unlink') context.store.delete(this._id(path));
      // A file can fail to load mid-edit, say with its title line deleted. That is an error
      // to show, not a rejection nothing awaits, which would stop the dev server.
      else if (event === 'add' || event === 'change')
        this._loadFile(context, path).catch((error: unknown) => context.logger.error(String(error)));
    });
  };

  private async _loadFile(context: LoaderContext, path: string): Promise<void> {
    const source = await readFile(path, 'utf8');
    const digest = context.generateDigest(source);
    const id = this._id(path);
    if (context.store.get(id)?.digest === digest) return;
    const page = new DocsPage(basename(path, '.md'), source);
    const filePath = relative(fileURLToPath(context.config.root), path);
    const data = await context.parseData({ id, data: { title: page.title }, filePath });
    const rendered = await context.renderMarkdown(page.body, { fileURL: new URL(`file://${path}`) });
    context.store.set({ id, data, body: page.body, filePath, digest, rendered });
  }

  private _id(path: string): string {
    return `docs/${basename(path, '.md')}`;
  }
}
