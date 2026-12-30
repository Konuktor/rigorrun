/** What `run` prints when the server turns requests away once the run has begun. */
import { expect, it } from 'vitest';
import { cli, project } from './permissionsProject.ts';

it('says which cases broke off, and what the server said', async () => {
  const { ledger, at, agentThat } = await project('key-north');
  const name = await agentThat(['north'], (count) => {
    if (count === 2) ledger.busy = true;
  });
  const { code, out } = await cli('run', ...at, '--agent', name);
  expect(code, out).not.toBe(0);
  const broken = out.split('\n\n').filter((part) => part.startsWith('HARNESS_FAILURE'));
  expect(broken.length, out).toBeGreaterThan(0);
  for (const part of broken) {
    expect(part).toMatch(/^ {2}why +RigorRun could not .*Too many requests/m);
    expect(part).not.toContain('said nothing');
  }
}, 60_000);
