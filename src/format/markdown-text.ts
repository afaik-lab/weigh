// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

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
    // Split and trimmed rather than matched with `\s*\n\s*`, which backtracks
    // badly on a long run of spaces with no line break in it.
    const lines = text.split('\n').map((l) => l.trim());
    return MarkdownText.prose(lines.filter((l) => l !== '').join(' '));
  }

  /** A table cell: one line, with the column separator escaped, code spans included. */
  static cell(text: string): string {
    return MarkdownText.pipes(MarkdownText.line(text));
  }

  /**
   * `text` with every `|` escaped, so it cannot end a table cell early.
   *
   * A backslash before a pipe is doubled too. Left alone, `a \| b` would
   * become `a \\| b`: an escaped backslash, then a bare pipe that splits the
   * cell.
   */
  static pipes(text: string): string {
    // One pass over the characters, counting the backslashes in a run. A
    // pattern like `(\\*)\|` retries every backslash in a long run that no
    // pipe follows, which is quadratic.
    let out = '';
    let slashes = 0;
    for (const char of text) {
      if (char === '\\') {
        slashes++;
        continue;
      }
      if (char === '|') out += '\\'.repeat(slashes * 2) + '\\|';
      else out += '\\'.repeat(slashes) + char;
      slashes = 0;
    }
    return out + '\\'.repeat(slashes);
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
    return `${fence}${language}\n${text.trimEnd()}\n${fence}`;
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

  /**
   * `edit` applied to everything but the code spans.
   *
   * A code span opens with a run of backticks and closes at the next run of
   * the same length. Found by pairing the runs rather than with one regular
   * expression: a pattern that looks ahead for the closing run backtracks on
   * text with many backticks, and this is linear in the length of the text.
   */
  private static _outsideCode(text: string, edit: (part: string) => string): string {
    const runs = [...text.matchAll(/`+/g)].map((m) => ({ start: m.index, end: m.index + m[0].length }));
    // For each run, the next run of the same length: the one that would close it.
    const closer = new Array<number | undefined>(runs.length);
    const latest = new Map<number, number>();
    for (let i = runs.length - 1; i >= 0; i--) {
      const length = runs[i]!.end - runs[i]!.start;
      closer[i] = latest.get(length);
      latest.set(length, i);
    }

    let out = '';
    let last = 0;
    let i = 0;
    while (i < runs.length) {
      const j = closer[i];
      // No run closes this one, so its backticks are text like any other.
      if (j === undefined) {
        i++;
        continue;
      }
      out += edit(text.slice(last, runs[i]!.start)) + text.slice(runs[i]!.start, runs[j]!.end);
      last = runs[j]!.end;
      i = j + 1;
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
