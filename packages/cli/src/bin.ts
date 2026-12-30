#!/usr/bin/env node
/**
 * Executable entry point. Kept separate from `main` so tests can drive the CLI
 * in-process without triggering a real exit.
 */
import { main } from './main.ts';
import { errorLine } from './ui.ts';

// Whoever reads the output may stop early, as `| head` does. The work goes on,
// and its exit code is still what it was: only the rest of the text is lost.
for (const stream of [process.stdout, process.stderr]) {
  stream.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });
}

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    // `main` handles every expected failure itself; anything reaching here is a
    // bug in RigorRun rather than a user error.
    errorLine(`internal error: ${(error as Error).message}`);
    if (process.env['RIGORRUN_DEBUG']) console.error(error);
    process.exitCode = 2;
  });
