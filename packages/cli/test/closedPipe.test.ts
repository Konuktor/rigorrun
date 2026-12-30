/** `rigorrun … | head`: whoever reads the output may stop before it is all written. */
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../../', import.meta.url));

/** Runs the CLI with the named streams closed at the other end before it writes a word. */
function unread(streams: ('stdout' | 'stderr')[], ...args: string[]) {
  const child = spawn(
    process.execPath,
    ['--import', 'tsx', join(root, 'packages/cli/src/bin.ts'), ...args],
    {
      cwd: root,
      env: { PATH: process.env['PATH'] ?? '', NO_COLOR: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  for (const stream of streams) child[stream].destroy();
  let err = '';
  child.stderr.on('data', (chunk: Buffer) => (err += chunk.toString()));
  return new Promise<{ code: number | null; err: string }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) => resolve({ code, err }));
  });
}

describe('output nobody reads to the end', () => {
  it('is no error: the command does its work and ends as it would have', async () => {
    const [helped, printed, failed] = await Promise.all([
      unread(['stdout'], '--help'),
      unread(['stdout'], 'permissions', 'draft', '--help'),
      unread(['stdout', 'stderr'], 'no-such-command'),
    ]);
    expect(helped).toEqual({ code: 0, err: '' });
    expect(printed).toEqual({ code: 0, err: '' });
    expect(failed.code).toBe(2);
  }, 60_000);
});
