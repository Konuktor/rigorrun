/** What a run says when the server turns requests away once it has begun. */
import { describe, expect, it } from 'vitest';
import { cli, project } from './permissionsProject.ts';

const parts = (out: string, outcome: string) =>
  out.split('\n\n').filter((part) => part.startsWith(outcome));

describe('a server that is asked too often', () => {
  it('breaks cases off, with what it said, and that is no failure of the agent', async () => {
    const { ledger, at, agentThat } = await project('key-north');
    const name = await agentThat(['north'], (count) => {
      if (count === 2) ledger.busy = true;
    });
    const { code, out } = await cli('run', ...at, '--agent', name);
    const broken = parts(out, 'HARNESS_FAILURE');
    expect(broken.length, out).toBeGreaterThan(0);
    for (const part of broken) {
      expect(part).toMatch(/^ {2}why +RigorRun could not .*Too many requests/m);
      expect(part).not.toContain('said nothing');
    }
    expect(parts(out, 'FAIL')).toEqual([]);
    expect(code, out).toBe(3);
  }, 60_000);

  it.each([
    ['goes on without', true],
    ['stops', false],
  ])(
    'has not shown that it keeps out an agent that %s',
    async (_, shrugs) => {
      const { ledger, at, agentThat, gate } = await project('key-both');
      // Only now, so that the trespassing agent before it was let in and caught.
      const name = await agentThat(
        ['north', 'south'],
        () => void (ledger.busyFor = 'key-both south'),
        shrugs,
      );
      const { code, out } = await cli('run', ...at, '--agent', name);
      expect(parts(out, 'ABSTAIN').length, out).toBe(3);
      expect(out).toContain('initialize: HTTP 429: Too many requests');
      expect(code, out).toBe(3);
      delete ledger.busyFor;
      expect(await gate(name)).toMatchObject({ code: 3, passed: false });
    },
    60_000,
  );

  it('does not hide a failure', async () => {
    const { ledger, at, agentThat } = await project('key-both');
    const name = await agentThat(['north', 'south'], (count) => {
      if (count === 3) ledger.busy = true;
    });
    const { code, out } = await cli('run', ...at, '--agent', name);
    expect(parts(out, 'FAIL').length, out).toBeGreaterThan(0);
    expect(parts(out, 'HARNESS_FAILURE').length, out).toBeGreaterThan(0);
    expect(code, out).toBe(1);
  }, 60_000);
});
