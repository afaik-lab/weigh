// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Refuses to run on a Node older than Weigh supports, with a message that says so.
 *
 * This replaces `engines.node` in package.json on purpose. With `engines` set,
 * npm on an older Node does not refuse the install: it skips every release that
 * asks for a newer Node and installs the highest one that does not, which is the
 * 0.0.0 placeholder. That install succeeds and has no `weigh` binary. Without
 * `engines`, npm installs the latest release and this check explains the problem.
 *
 * The minimum comes from p-queue, which declares node >=22.
 *
 * Imported first in cli.ts: ES imports are evaluated in source order, so this
 * runs before any dependency that might need the newer Node.
 */
export class NodeVersion {
  static readonly MINIMUM_MAJOR = 22;

  static enforce(): void {
    const major = Number(process.versions.node.split('.')[0]);
    if (major >= NodeVersion.MINIMUM_MAJOR) return;
    process.stderr.write(
      `Weigh needs Node ${NodeVersion.MINIMUM_MAJOR} or later; this is Node ${process.versions.node}.\n` +
        `Upgrade Node, then run weigh again.\n`,
    );
    process.exit(1);
  }
}

NodeVersion.enforce();
