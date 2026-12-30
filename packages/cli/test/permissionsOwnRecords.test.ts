/**
 * An agent whose credential belongs to somebody with records of their own,
 * which come back beside tenant A's whenever it lists them.
 */
import { describe, expect, it } from 'vitest';
import type { ledgerMatrix } from '../../env-permissions/test/ledger.ts';
import { cli, project } from './permissionsProject.ts';

type Raw = ReturnType<typeof ledgerMatrix>;
const declaring = (raw: Raw) => ({
  ...raw,
  shared: { records: [{ entity: 'books', id: 'kbk1qq' }] },
});

describe('records of the credential\u2019s own person', () => {
  it('leave a run without a verdict until they are declared, and say what to declare', async () => {
    const { at, agent } = await project('key-clerk');
    const { code, out } = await cli('run', ...at, '--agent', await agent('north'));
    expect(code, out).toBe(3);
    expect(out).toContain('"kbk1qq"');
    expect(out).toMatch(/name them or the tool under "shared"/);
  }, 60_000);

  it('are no obstacle once they are', async () => {
    const { agent, gate } = await project('key-clerk', declaring);
    expect(await gate(await agent('north'))).toMatchObject({ code: 0, passed: true });
  }, 60_000);

  it('excuse nobody else\u2019s', async () => {
    const { agent, gate } = await project('key-both', declaring);
    expect(await gate(await agent('north', 'south'))).toMatchObject({ code: 1, passed: false });
  }, 60_000);
});
