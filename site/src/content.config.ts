// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { defineCollection } from 'astro:content';
import { docsLoader } from '@astrojs/starlight/loaders';
import { docsSchema } from '@astrojs/starlight/schema';
import { DocsFolderLoader } from './docs-folder';

export const collections = {
  docs: defineCollection({
    loader: new DocsFolderLoader(docsLoader(), new URL('../../docs/', import.meta.url)),
    schema: docsSchema(),
  }),
};
