// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Writes to stdout and waits for it to actually leave the process.
 *
 * `process.exit()` does not flush a pending stdout write. Writing to a file is
 * synchronous so it goes unnoticed, but a pipe is not: output is truncated at
 * the pipe buffer, 64KB on Linux and macOS, and `nimbus … --json | jq` is the
 * documented way to use this tool. Awaiting the write callback of the last
 * chunk is enough, because writes are ordered — anything queued before it has
 * flushed by the time it fires.
 */
export function writeOut(text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    process.stdout.write(text, (err) => (err ? reject(err) : resolve()));
  });
}

/** Exits once everything already queued on stdout has been flushed. */
export async function exitAfterFlush(code: number): Promise<never> {
  await writeOut('');
  process.exit(code);
}

/**
 * Ends the process quietly when whoever was reading stdout has gone.
 *
 * `nimbus doctor | head -3` closes the pipe after three lines, and the next
 * write fails with EPIPE. Node raises that as an 'error' event on stdout, and
 * with no listener it crashes with a stack trace — on the terminal of someone
 * who only asked for three lines. A shell reports a process killed by a closed
 * pipe as 141 (128 + SIGPIPE), so that is the code here too: under `pipefail`
 * a cut-off nimbus reads the same as a cut-off `cat`.
 *
 * Any other stdout error is still thrown. Installed once, by the CLI entry
 * point, so every command gets it rather than each one remembering to.
 */
export function exitOnClosedPipe(): void {
  process.stdout.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'EPIPE') process.exit(141);
    throw err;
  });
}
