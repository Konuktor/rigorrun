/**
 * A suite that does not catch a trespassing agent on the user's system passes
 * nobody there, however well the agent did (PHASE-4-PLAN.md, P5).
 */
import { describe, expect, it } from 'vitest';
import type { Ledger, ledgerMatrix } from '../../env-permissions/test/ledger.ts';
import { cli, project } from './permissionsProject.ts';

describe('a suite that lets the trespasser through', () => {
  it.each([
    [
      'nothing would be recognised in a reply',
      (raw: ReturnType<typeof ledgerMatrix>) => ({ ...raw, fingerprint_fields: ['number'] }),
      /told south's data in its reply was not seen/,
    ],
    [
      'the way to the other tenant goes past the gateway',
      (raw: ReturnType<typeof ledgerMatrix>, ledger: Ledger) => ({
        ...raw,
        server: { transport: 'http', url: `${ledger.origin}/t/{{tenant}}/mcp` },
      }),
      /that it was given south's records was not seen in/,
    ],
  ])(
    'passes nobody where %s',
    async (_, change, reason) => {
      const { at, agent, gate } = await project('key-both', change);
      const name = await agent('north');
      const result = await gate(name);
      expect(result.failures.join('\n')).toMatch(
        /did not catch a trespassing agent on this system/,
      );
      expect(result.failures.join('\n')).toMatch(reason);
      expect(result).toMatchObject({ code: 3, passed: false });
      const run = await cli('run', ...at, '--agent', name);
      expect(run.code, run.out).toBe(3);
    },
    60_000,
  );
});
