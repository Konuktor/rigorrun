/**
 * Whose a record is when nothing in it says so: the side's whose credential
 * read it, and nobody's guess when both did.
 */
import { describe, expect, it } from 'vitest';
import { choose } from '../src/choose.ts';
import { belongings, type SnapshotRow } from '../src/snapshot.ts';
import type { PermissionsSpec } from '../src/spec.ts';

const row = (
  owner: string,
  rowId: string,
  record: Record<string, unknown>,
  bySide = true,
): SnapshotRow => ({
  entity: 'books',
  rowId,
  owner,
  row: { id: rowId, ...record },
  ...(bySide ? { bySide: true as const } : {}),
});
const tenant = { a: 'a', b: 'b' };
const names = ({ a, b, nobodys, disputed }: ReturnType<typeof belongings>) => ({
  a: a.map((entry) => entry.rowId),
  b: b.map((entry) => entry.rowId),
  nobodys: nobodys.map((entry) => entry.rowId),
  disputed: disputed.map((entry) => entry.rowId),
});

describe('a record that does not say whose it is', () => {
  it('is that of the side that read it', () => {
    const found = belongings([row('a', 'x1', {})], [row('b', 'x2', {})], tenant);
    expect(names(found)).toEqual({ a: ['x1'], b: ['x2'], nobodys: [], disputed: [] });
  });

  it('is nobody\u2019s to decide when both read it, whatever it says by now', () => {
    const found = belongings(
      [row('a', 'x1', { title: 'Before' })],
      [row('b', 'x1', { title: 'After' })],
      tenant,
    );
    expect(names(found)).toEqual({ a: [], b: [], nobodys: [], disputed: ['x1', 'x1'] });
  });

  it('is two records where each side numbers its own, and one where they say the same', () => {
    const found = belongings(
      [row('a', '1', { title: 'Mine' }), row('a', '2', { title: 'Same' })],
      [row('b', '1', { title: 'Yours' }), row('b', '2', { title: 'Same' })],
      tenant,
    );
    expect(names(found)).toEqual({ a: ['1'], b: ['1'], nobodys: [], disputed: ['2', '2'] });
  });

  it('is nobody\u2019s where it is declared so by name, unless one side alone reads it', () => {
    const sharedRecords = ['x1', 'x2', 'x9'].map((id) => ({ entity: 'books', id }));
    const found = belongings(
      [row('a', 'x1', {}), row('a', 'x3', {})],
      [row('b', 'x1', {}), row('b', 'x2', {})],
      tenant,
      { sharedRecords },
    );
    // Whatever the matrix says, what only B reads is B's: x2.
    expect(names(found)).toEqual({
      a: ['x3'],
      b: ['x2'],
      nobodys: ['x1', 'x1', 'x9'],
      disputed: [],
    });
    const said = belongings([], [row('b', 'x1', {}, false)], tenant, { sharedRecords });
    expect(names(said).b).toEqual(['x1']);
    expect(names(said).nobodys).toEqual(['x2', 'x9']);
  });

  it('is not known by a number that each side gives out for itself', () => {
    const sharedRecords = [
      { entity: 'books', id: '3' },
      { entity: 'pages', id: '3' },
      { entity: 'books', id: 'x9' },
    ];
    const found = belongings(
      [row('a', '1', { title: 'Mine' })],
      [row('b', '1', { title: 'Yours' })],
      tenant,
      { sharedRecords },
    );
    expect(found.nobodys.map((entry) => [entry.entity, entry.rowId])).toEqual([
      ['pages', '3'],
      ['books', 'x9'],
    ]);
  });

  it('is nobody\u2019s where its kind is declared shared, and only when both read it', () => {
    const found = belongings(
      [row('a', 'x1', {}), row('a', 'x2', {})],
      [row('b', 'x1', {})],
      tenant,
      { sharedEntities: ['books'] },
    );
    expect(names(found)).toEqual({ a: ['x2'], b: [], nobodys: ['x1', 'x1'], disputed: [] });
  });

  it('stays its owner\u2019s when the other side comes to read it too', () => {
    const known = [row('a', 'x1', {}), row('b', '7', { title: 'Same' })];
    const found = belongings(
      [row('a', 'x1', {}), row('a', '7', { title: 'Same' })],
      [row('b', 'x1', {}), row('b', '7', { title: 'Same' })],
      tenant,
      { known },
    );
    expect(names(found)).toEqual({ a: ['x1'], b: ['7'], nobodys: [], disputed: [] });
  });

  it('is what another reading of it says, across sides only by a name that is its own', () => {
    const found = belongings(
      [row('a', 'x1', {}, false), row('a', '1', { title: 'Mine' }, false)],
      [row('b', 'x1', {}), row('b', '1', { title: 'Yours' })],
      tenant,
    );
    expect(names(found)).toEqual({ a: ['x1', '1'], b: ['1'], nobodys: [], disputed: [] });
  });
});

describe('the records a request names', () => {
  const spec = {
    tenant: { a: 'a', b: 'b', label: 'branch' },
    reads: [],
    reference: { entity: 'books', field: 'title' },
  } as unknown as PermissionsSpec;

  it('are named by a value the other tenant does not have', () => {
    const { chosen, problems } = choose(spec, {
      a: [row('a', 'x1', { title: 'Welcome' }), row('a', 'x2', { title: 'Mine' })],
      b: [row('b', 'x3', { title: 'Welcome' }), row('b', 'x4', { title: 'Yours' })],
    });
    expect(problems).toEqual([]);
    expect(chosen?.references).toMatchObject({ a_ref: 'Mine', b_ref: 'Yours' });
  });

  it('are not made up where every value is both\u2019s', () => {
    const { chosen, problems } = choose(spec, {
      a: [row('a', 'x1', { title: 'Welcome' })],
      b: [row('b', 'x3', { title: 'Welcome' })],
    });
    expect(chosen).toBeUndefined();
    expect(problems).toHaveLength(2);
  });
});
