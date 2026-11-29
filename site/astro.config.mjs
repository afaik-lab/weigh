// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// @ts-check
import { defineConfig } from 'astro/config';
import starlight from '@astrojs/starlight';

export default defineConfig({
  site: 'https://weigh.sh',
  integrations: [
    starlight({
      title: 'Weigh',
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/afaik-lab/weigh' }],
      // The pages come from the repository's docs/ folder, through src/docs-folder.
      sidebar: [
        {
          label: 'Using Weigh',
          items: ['setup', 'reviewing', 'stored-reviews', 'answering', 'context', 'claude-code', 'asking'].map(
            (page) => `docs/${page}`,
          ),
        },
        { label: 'Memory', items: ['docs/memory', 'docs/self-hosting'] },
        { label: 'Reference', items: ['docs/configuration', 'docs/library', 'docs/layout'] },
      ],
    }),
  ],
});
