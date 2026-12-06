// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// One page of the repository's docs/, made ready for Starlight. The files are written to
// read well on GitHub, so they carry their title as a leading `# heading` rather than
// frontmatter, and link to each other as `context.md`. Here the heading becomes the title,
// the links point at the site's pages, and a link to the repository opens in a new tab.
export class DocsPage {
  static readonly REPO = 'https://github.com/afaik-lab/weigh/blob/main/';

  readonly title: string;
  readonly body: string;

  constructor(
    readonly slug: string,
    source: string,
  ) {
    const [first, ...rest] = source.split('\n');
    if (!first?.startsWith('# ')) throw new Error(`docs/${slug}.md must start with a # title`);
    this.title = first.slice(2).trim();
    this.body = rest
      .join('\n')
      .replace(/(?<!!)\[([^\]]*)\]\(([^)\s]+)\)/g, (_, text: string, href: string) => this._link(text, href));
  }

  // Markdown links have no way to say where they open, so a link to GitHub is written as
  // HTML. The text between the tags is still read as Markdown.
  private _link(text: string, href: string): string {
    const target = this._href(href);
    if (!target.startsWith(DocsPage.REPO)) return `[${text}](${target})`;
    return `<a href="${target}" target="_blank" rel="noopener">${text}</a>`;
  }

  // Another docs page becomes its site page; a file elsewhere in the repository, such as
  // ../.env.example, becomes its page on GitHub. Anything else is left alone.
  private _href(href: string): string {
    if (href.startsWith('#') || /^[a-z]+:/.test(href)) return href;
    const hash = href.indexOf('#');
    const path = hash === -1 ? href : href.slice(0, hash);
    const anchor = hash === -1 ? '' : href.slice(hash);
    if (path.startsWith('../')) return DocsPage.REPO + path.slice(3) + anchor;
    if (path.endsWith('.md') && !path.includes('/')) return `/docs/${path.slice(0, -3)}/${anchor}`;
    return href;
  }
}
