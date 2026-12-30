import { describe, expect, it } from 'vitest';
import { canonicalState, contentOf, snapshot, type ToolCaller } from '../src/snapshot.ts';

describe('snapshot', () => {
  it('reads records reached through another, and gives them their parent owner', async () => {
    const call: ToolCaller = async (tool, args) => {
      if (tool === 'list_people') {
        return {
          items: [
            { id: 'p1', tenant: 'x' },
            { id: 'p2', tenant: 'y' },
          ],
        };
      }
      if (tool === 'list_bookings') {
        return { items: [{ id: `b-${String(args['person'])}`, when: '09:00' }] };
      }
      throw new Error(tool);
    };
    const rows = await snapshot(
      call,
      [
        { tool: 'list_people', args: {}, rows: 'items', entity: 'people' },
        {
          tool: 'list_bookings',
          args: {},
          rows: 'items',
          entity: 'bookings',
          for_each: { entity: 'people', arg: 'person', field: 'id' },
        },
      ],
      { tenant: 'x', field: 'tenant' },
    );
    expect(rows.filter((r) => r.entity === 'bookings').map((r) => [r.rowId, r.owner])).toEqual([
      ['b-p1', 'x'],
      ['b-p2', 'y'],
    ]);
  });
});

describe('an answer with one record on each line', () => {
  const lines = (...records: unknown[]) => records.map((one) => JSON.stringify(one)).join('\n');
  const list = { tool: 'list', args: {}, rows: '', entity: 'things' };
  const read = (answer: unknown) => snapshot(async () => answer, [list], { tenant: 'x' });

  it('is the list of them, plain or wrapped', () => {
    const text = lines({ id: 'a' }, { id: 'b', of: [1] });
    expect(contentOf(text)).toEqual({ value: [{ id: 'a' }, { id: 'b', of: [1] }] });
    expect(contentOf({ result: `${text}\r\n\n` })).toEqual(contentOf(text));
  });

  it('stays prose when one line is anything else: nothing is left out in silence', () => {
    for (const other of ['and 3 more', '12', '"b"', '[{"id":"b"}]', '{"id":"b"']) {
      expect(contentOf(`${lines({ id: 'a' })}\n${other}`)).toHaveProperty('prose');
    }
    expect(contentOf('first\nsecond')).toEqual({ prose: 'first\nsecond' });
  });

  it('is read as the list of a tenant with two records, with one, and with none', async () => {
    const ids = async (answer: string) => (await read(answer)).map((row) => row.rowId);
    expect(await ids(lines({ id: 'a' }, { id: 'b' }))).toEqual(['a', 'b']);
    expect(await ids(lines({ id: 'a' }))).toEqual(['a']);
    expect(await ids('')).toEqual([]);
  });

  it('is not made of an answer that holds the list, or that names no record', async () => {
    await expect(read({ id: 'req_1', things: [{ id: 'a' }] })).rejects.toThrow('did not return');
    await expect(read({ total: 0 })).rejects.toThrow('did not return a list');
    await expect(read(null)).rejects.toThrow('did not return a list');
    await expect(
      snapshot(async () => ({ id: 'a' }), [{ ...list, rows: 'things' }], { tenant: 'x' }),
    ).rejects.toThrow('did not return a list at "things"');
  });
});

describe('canonicalState', () => {
  it('keeps two tenants’ records that the server numbers alike apart', () => {
    // As one row, a change to one tenant's would hide behind the other's.
    const row = (owner: string, state: string) => ({
      entity: 'orders',
      rowId: '1',
      owner,
      row: { id: 1, tenant: owner, state },
    });
    const table = canonicalState([row('x', 'paid'), row('y', 'open')], []).entities['Row']!;
    expect(Object.values(table).map((entry) => entry['owner'])).toEqual(['x', 'y']);
    expect(new Set(Object.values(table).map((entry) => entry['key'])).size).toBe(2);
  });
});
