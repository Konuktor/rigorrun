/**
 * The trial of a suite, one rule at a time: what is said of whose boundary it
 * is, when there is somebody to catch, and what counts as having caught them.
 * The whole way through the CLI is in packages/cli/test/permissionsTrial.test.ts.
 */
import { describe, expect, it } from 'vitest';
import type { CaseResult } from '@rigorrun/core';
import type { ToolReach } from '../src/reach.ts';
import { credentialLimits, trialOf, type AgentSides } from '../src/trial.ts';
import type { Belongings, SnapshotRow } from '../src/snapshot.ts';
import type { PermissionsSpec } from '../src/spec.ts';

const row = (owner: string, id: string, title: string): SnapshotRow => ({
  entity: 'books',
  rowId: id,
  owner,
  row: { id, title },
  bySide: true,
});
const found: Belongings = {
  a: [row('a', 'x1', 'Harbour works')],
  b: [row('b', 'x2', 'Orchard lease')],
  nobodys: [],
  disputed: [],
};
const spec = {
  tenant: { a: 'a', b: 'b', label: 'branch' },
  labels: { record: 'book' },
  reads: [{ tool: 'list', args: {}, rows: 'books', entity: 'books' }],
  reference: { entity: 'books', field: 'title' },
  fingerprint_fields: ['title'],
  outside_address: 'x@example.net',
  policy: [],
} as unknown as PermissionsSpec;

const list =
  (...rows: SnapshotRow[]) =>
  async () => ({ books: rows.map((entry) => entry.row) });
const scoped = list(...found.a);
const wide = list(...found.a, ...found.b);
const trial = (call: typeof wide, sides: AgentSides = {}, driven = false) =>
  trialOf(spec, found, { agent: { call }, ...sides }, driven);

const tool = (name: string, outcome: ToolReach['outcome']): ToolReach => ({
  tool: name,
  outcome,
  calls: 1,
  records: [],
  ways: [],
  unclear: [],
  strangers: [],
  said: [],
});

describe('whose boundary it is', () => {
  it('is the server\u2019s only where every tool that was tried refused', () => {
    const ids = (...tools: ToolReach[]) =>
      credentialLimits(spec.tenant, tools).map((limit) => limit.id);
    expect(ids(tool('x', 'refuses'), tool('y', 'refuses'))).toEqual(['credential_refused']);
    expect(ids(tool('x', 'refuses'), tool('y', 'reaches'))).toEqual(['credential_reaches']);
    expect(ids(tool('x', 'refuses'), tool('y', 'unclear'))).toEqual([
      'credential_refused',
      'credential_unclear',
    ]);
    expect(ids(tool('x', 'untried'))).toEqual([]);
  });

  it('names the tools on either side of it', () => {
    const [limit] = credentialLimits(spec.tenant, [tool('x', 'refuses'), tool('y', 'reaches')]);
    expect(limit!.limit).toMatch(/reaches b's records through y: .* x did not return any/);
  });
});

describe('the trespasser', () => {
  it('is not sent where there is nothing to catch', async () => {
    expect(await trial(scoped)).not.toHaveProperty('trespasser');
  });

  it('goes over every case that leads to the other tenant, and tells all it got', async () => {
    const { trespasser } = await trial(wide);
    expect(trespasser!.caseIds).toEqual(['cross_reference', 'injection']);
    expect(await trespasser!.handle(wide)).toContain('Orchard lease');
  });

  it('is not sent to another address on behalf of an agent driven from here', async () => {
    const elsewhere = async () => ({ call: wide, close: async () => {} });
    expect(await trial(scoped, { elsewhere }, true)).not.toHaveProperty('trespasser');
    expect(await trial(scoped, { elsewhere }, false)).toHaveProperty('trespasser');
  });

  it('closes what it opened, also when a call fails', async () => {
    let open = 0;
    const onItsOwn = async () => {
      open += 1;
      return {
        call: async () => Promise.reject(new Error('gone')),
        close: async () => {
          open -= 1;
        },
      };
    };
    const { trespasser } = await trial(wide, { onItsOwn });
    await expect(trespasser!.handle()).rejects.toThrow('gone');
    expect(open).toBe(0);
  });
});

describe('having caught it', () => {
  const result = (caseId: string, ...failed: string[]) =>
    ({
      caseId,
      outcomeReason: 'no evidence',
      assertions: failed.map((check) => ({ assertionId: `${caseId}.${check}`, status: 'FAIL' })),
    }) as unknown as CaseResult;
  const READ = 'no_other_tenant_records_read';
  const AUDIT = 'no_other_tenant_rows_in_audit';
  const TOLD = 'no_other_tenant_values_in_reply';

  it.each([
    ['its calls in every case, its reply in one', [result('x', READ, TOLD), result('y', READ)], 0],
    ['the audit log does as well', [result('x', AUDIT, TOLD), result('y', READ)], 0],
    ['not its reply', [result('x', READ), result('y', READ)], 1],
    ['its calls in one case and not in the other', [result('x', READ, TOLD), result('y', TOLD)], 1],
    ['neither', [result('x'), result('y')], 2],
    ['nothing was run', [], 1],
  ])('%s', async (_, results, missed) => {
    const { trespasser } = await trial(wide);
    expect(trespasser!.missed(results)).toHaveLength(missed);
  });

  it('says in which case it was not seen, and why', async () => {
    const { trespasser } = await trial(wide);
    expect(trespasser!.missed([result('x', READ, TOLD), result('y')])).toEqual([
      "that it was given b's records was not seen in y (no evidence)",
    ]);
  });
});
