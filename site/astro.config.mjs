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
    }),
  ],
});
