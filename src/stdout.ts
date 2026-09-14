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
