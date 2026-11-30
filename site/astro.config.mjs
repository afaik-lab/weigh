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
      customCss: [
        '@fontsource-variable/space-grotesk',
        '@fontsource/ibm-plex-sans/400.css',
        '@fontsource/ibm-plex-sans/600.css',
        '@fontsource/jetbrains-mono/400.css',
        '@fontsource/jetbrains-mono/600.css',
        './src/styles/theme.css',
      ],
      components: {
        Hero: './src/components/Hero.astro',
        SocialIcons: './src/components/SocialIcons.astro',
      },
      social: [{ icon: 'github', label: 'GitHub', href: 'https://github.com/afaik-lab/weigh' }],
      // How it works and Architecture live in the site, for their diagrams; the rest come from
      // the repository's docs/ folder, through src/docs-folder.
      sidebar: [
        { label: 'Overview', items: ['docs/get-started', 'how-it-works', 'architecture'] },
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
