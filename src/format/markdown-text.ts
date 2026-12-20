// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** An inline code span, matched by a closing run of the same length. */
const CODE_SPAN = /(`+)[\s\S]*?(?<!`)\1(?!`)/g;

/** `@name` or `@org/team`, where GitHub would read a mention. */
const MENTION = /(^|[^\w`])@([A-Za-z0-9][\w-]*)/g;

/** `#12`, where GitHub would link issue or pull request 12. Not the `&#` that starts an entity. */
const REFERENCE = /(?<!&)#(\d)/g;

/** Put between `#` and a number, it keeps the two apart for GitHub and shows nothing. */
const WORD_JOINER = '&#8288;';

/**
 * Text from a review, made safe to put in markdown.
 *
 * The prose in a review is the model's, and it was not written to be pasted
 * into a page. A `</details>` in a title closes a section early. A `<!--`
 * hides the rest of the page. An `@name` notifies a stranger once the markdown
 * is posted, and a `#12` links to whatever issue 12 is in that repository. So
 * HTML is escaped, and mentions and references are broken with an invisible
 * character, the way dependabot writes `@&#8203;name` in its release notes.
 *
 * Markdown emphasis and code are left alone, because the model writes them on
 * purpose. Code spans are skipped by the escaping too: inside one, all of the
 * above is already inert, and an escape there would be printed as written.
 */
export class MarkdownText {
  /** Prose: paragraphs kept, markdown kept, HTML and mentions made inert. */
  static prose(text: string): string {
    return MarkdownText._outsideCode(text.trim(), (part) => MarkdownText._inert(part));
  }

  /** One line of prose. Line breaks fold to spaces, so a heading or list item stays whole. */
  static line(text: string): string {
    return MarkdownText.prose(text.replace(/\s*\n\s*/g, ' '));
  }

  /** A table cell: one line, with the column separator escaped, code spans included. */
  static cell(text: string): string {
    return MarkdownText.line(text).replace(/\|/g, '\\|');
  }

  /** An inline code span that holds any text, backticks included. */
  static code(text: string): string {
    const fence = '`'.repeat(MarkdownText._longestRun(text) + 1);
    // A span that starts or ends with a backtick needs a space to tell the
    // content from the fence. The space is stripped when it is rendered.
    const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
    return `${fence}${pad}${text}${pad}${fence}`;
  }

  /**
   * A fenced block that holds any snippet, fences included.
   *
   * The language is only ever one of a few known names, never the model's
   * text: anything after the fence is read as part of the info string.
   */
  static fence(text: string, language = ''): string {
    const fence = '`'.repeat(Math.max(3, MarkdownText._longestRun(text) + 1));
    return `${fence}${language}\n${text.replace(/\s+$/, '')}\n${fence}`;
  }

  /**
   * `#3`, the way a finding is named, without GitHub reading it as issue 3.
   *
   * The number is how a reader refers to a finding afterwards ("#3 is
   * intentional"), so it reads as written. Only the link is taken away.
   */
  static number(n: number): string {
    return `#${WORD_JOINER}${n}`;
  }

  private static _inert(text: string): string {
    return text
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(MENTION, '$1@&#8203;$2')
      .replace(REFERENCE, `#${WORD_JOINER}$1`);
  }

  /** `edit` applied to everything but the code spans. */
  private static _outsideCode(text: string, edit: (part: string) => string): string {
    let out = '';
    let last = 0;
    for (const match of text.matchAll(CODE_SPAN)) {
      out += edit(text.slice(last, match.index)) + match[0];
      last = match.index + match[0].length;
    }
    return out + edit(text.slice(last));
  }

  /** The longest run of backticks in `text`. */
  private static _longestRun(text: string): number {
    let longest = 0;
    for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
    return longest;
  }
}
