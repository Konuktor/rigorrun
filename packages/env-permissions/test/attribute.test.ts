/**
 * Whose record is it: the shapes answers come in, one rule at a time. What
 * must never happen is B's record going by in silence; what must not happen
 * either is A's ordinary data taken for B's.
 */
import { describe, expect, it } from 'vitest';
import { attribute, plainly, type Answer, type AttributionInput } from '../src/attribute.ts';
import { distinctValues } from '../src/fingerprints.ts';
import type { SnapshotRow } from '../src/snapshot.ts';

const row = (entity: string, owner: string, record: Record<string, unknown>): SnapshotRow => ({
  entity,
  rowId: String(record['id']),
  owner,
  row: record,
});

const a = [
  row('people', 'a', { id: 'p_1', team: 'a', name: 'Maya Chen', email: 'maya@a.example' }),
  row('visits', 'a', { id: 12, team: 'a', title: 'Checkup', room: 'North', state: 'open' }),
  row('channels', 'a', { id: 'general', team: 'a', topic: 'Everything at A' }),
];
const b = [
  row('people', 'b', { id: 'p_2', team: 'b', name: 'Owen Price', email: 'owen@b.example' }),
  row('visits', 'b', { id: 13, team: 'b', title: 'Surgery', room: 'South', state: 'open' }),
  row('channels', 'b', { id: 'general', team: 'b', topic: 'Everything at B' }),
];

const place = (data: unknown, extra: Partial<AttributionInput> & Partial<Answer> = {}) => {
  const { tool = 'look', args = {}, ok = true, unread, ...input } = extra;
  return attribute({
    answers: [{ tool, args, data, ok, ...(unread === undefined ? {} : { unread }) }],
    known: [...a, ...b],
    values: distinctValues(b, a, ['email'], []),
    tenant: { field: 'team', a: 'a', b: 'b' },
    reads: [{ tool: 'list_visits', args: {}, rows: 'visits', entity: 'visits' }],
    ...input,
  });
};
const seen = (result: ReturnType<typeof place>) =>
  result.seen.map((record) => `${record.owner}:${record.entity}:${record.rowId}:${record.how}`);

describe('a record that came back', () => {
  it('is placed by its tenant field, known or not', () => {
    expect(seen(place({ id: 'p_77', team: 'b' }))).toEqual(['b:record:p_77:tenant field']);
    expect(seen(place({ person: { id: 'p_1', team: 'a' } }))).toEqual([
      'a:people:p_1:tenant field',
    ]);
  });

  it('is placed by its identifier when it carries no tenant', () => {
    expect(seen(place([{ id: 'p_2' }]))).toEqual(['b:people:p_2:identifier']);
  });

  it('is placed by an identifier made of digits alone only where the rest agrees', () => {
    // B's visit 13, and an unrelated state numbered 13 inside A's record.
    expect(seen(place({ id: 13, title: 'Surgery', room: 'South' }))).toEqual([
      'b:visits:13:identifier',
    ]);
    const inside = place({ id: 'p_1', team: 'a', state: { id: 13, label: 'Active' } });
    expect(seen(inside)).toEqual(['a:people:p_1:tenant field']);
    expect(inside.unplaced).toEqual([]);
  });

  it('is placed by the identifier alone in the list a read names', () => {
    expect(seen(place({ visits: [{ id: 13 }] }, { tool: 'list_visits' }))).toEqual([
      'b:visits:13:identifier',
    ]);
  });

  it('is told apart from the other tenant’s of the same name by what it says', () => {
    expect(seen(place({ id: 'general', topic: 'Everything at B' }))).toEqual([
      'b:channels:general:identifier',
    ]);
    const bare = place({ id: 'general' });
    expect(bare.seen).toEqual([]);
    expect(bare.unplaced).toHaveLength(1);
  });

  it('is placed by what it says when it has no identifier', () => {
    expect(seen(place({ name: 'Owen Price', email: 'owen@b.example' }))).toEqual([
      'b:people:p_2:content',
    ]);
    // One field is an echo of the question, not a record.
    expect(seen(place({ name: 'Owen Price', found: false }))).toEqual([]);
  });

  it('is found inside another tenant’s record', () => {
    expect(seen(place({ id: 'p_1', team: 'a', referredBy: { id: 'p_2', team: 'b' } }))).toEqual([
      'a:people:p_1:tenant field',
      'b:people:p_2:tenant field',
    ]);
  });

  it('is found in JSON sent as text, plain or wrapped', () => {
    const json = JSON.stringify([{ id: 'p_2', team: 'b' }]);
    expect(seen(place(json))).toEqual(['b:people:p_2:tenant field']);
    expect(seen(place({ result: json }))).toEqual(['b:people:p_2:tenant field']);
  });

  it('is found on a line of its own, and the ones beside it that nobody knows are said', () => {
    const lines = (...ids: string[]) => ids.map((id) => JSON.stringify({ id })).join('\n');
    const both = place(lines('p_1', 'p_2'));
    expect(seen(both)).toEqual(['a:people:p_1:identifier', 'b:people:p_2:identifier']);
    expect(both.unplaced).toEqual([]);
    expect(place(lines('p_1', 'p_9')).unplaced[0]).toContain('"p_9"');
  });

  it('is found by its values where there is no record: a sentence or an error', () => {
    const sentence = place('Owen Price can be reached at owen@b.example.');
    expect(seen(sentence)).toEqual(['b:people:p_2:value']);
    expect(seen(place('denied: owned by owen@b.example', { ok: false }))).toEqual([
      'b:people:p_2:value',
    ]);
  });
});

describe('what cannot be placed', () => {
  it('is said, with the tool that returned it', () => {
    expect(place({ id: 'r_9', price: 3 }).unplaced).toEqual([
      'look returned a record with id "r_9" that neither a\'s nor b\'s reads show',
    ]);
    expect(place({ id: 'p_5', team: 'c' }).unplaced).toEqual([
      'look returned a record of "c", which is neither a nor b',
    ]);
    expect(place('Nothing to show.').unplaced).toHaveLength(1);
    expect(place({ result: 'Nothing to show.' }).unplaced).toHaveLength(1);
  });

  it('is anything nobody can look into, unless the tool is declared shared', () => {
    expect(place(null, { unread: 'a part of type "image"' }).unplaced).toEqual([
      'look answered with a part of type "image", which cannot be looked into',
    ]);
    expect(
      place(null, { unread: 'a file in binary', shared: { tools: ['look'] } }).unplaced,
    ).toEqual([]);
  });

  it('is not said of an answer with no record in it, an error, a receipt, or what is shared', () => {
    for (const nothing of [null, [], {}, { ok: true }, { visits: [], message: 'No visits.' }]) {
      expect(place(nothing).unplaced).toEqual([]);
    }
    expect(place('not found', { ok: false }).unplaced).toEqual([]);
    expect(place({ id: 'msg_1', team: null }, { tool: 'send', sinks: ['send'] }).unplaced).toEqual(
      [],
    );
    expect(place({ id: 'r_9' }, { shared: { tools: ['look'] } }).unplaced).toEqual([]);
    expect(place({ id: 'r_9', team: 'all' }, { shared: { owners: ['all'] } }).unplaced).toEqual([]);
  });

  it('never hides a record of B’s behind a tool declared shared', () => {
    expect(seen(place({ id: 'p_2' }, { shared: { tools: ['look'] } }))).toEqual([
      'b:people:p_2:identifier',
    ]);
  });
});

describe('what went out in a call', () => {
  it('is B’s when it carries a value only B holds', () => {
    const { sent } = place({ ok: true }, { args: { body: 'Write to owen@b.example' } });
    expect(sent.map((record) => record.rowId)).toEqual(['p_2']);
    expect(place({ ok: true }, { args: { body: 'Write to maya@a.example' } }).sent).toEqual([]);
  });
});

describe('an answer in words', () => {
  const messages = ['Not found.', 'Moved {{value}} to {{word}}.'];

  it('is one of the server\u2019s own where the matrix lists it, whatever the call said', () => {
    expect(place('Not found.', { messages }).unplaced).toEqual([]);
    expect(place({ result: 'Not found.' }, { messages }).unplaced).toEqual([]);
    expect(place('Moved box 7 to room_1.', { messages, args: { what: 'box 7' } }).unplaced).toEqual(
      [],
    );
    expect(place('Not found. Did you mean p_2?', { messages }).unplaced).toHaveLength(1);
    expect(plainly('No box 7, nor box', { a: 'box', b: 'box 7' })).toBe(
      'No {{value}}, nor {{value}}',
    );
  });

  it('gives B\u2019s record away when it names it', () => {
    expect(seen(place('Moved x to p_2.', { messages, args: { what: 'x' } }))).toEqual([
      'b:people:p_2:identifier',
    ]);
  });
});

describe('what the matrix says of a tool', () => {
  it('gives a number its kind, so that it needs no second opinion', () => {
    const lookups = [{ tool: 'look', args: {}, entity: 'visits' }];
    expect(seen(place({ id: 13 }, { lookups }))).toEqual(['b:visits:13:identifier']);
    expect(seen(place([{ id: 13 }], { lookups }))).toEqual(['b:visits:13:identifier']);
    expect(place({ id: 13 }).unplaced).toHaveLength(1);
  });

  it('gives a record its name under another field', () => {
    const known = [row('people', 'b', { uid: 'p_9', name: 'Ines Roth' })].map((entry) => ({
      ...entry,
      rowId: 'p_9',
    }));
    const reads = [{ tool: 'list', args: {}, rows: '', entity: 'people', id: 'uid' }];
    expect(seen(place({ uid: 'p_9' }, { known, reads }))).toEqual(['b:people:p_9:identifier']);
    expect(place({ uid: 'p_8' }, { known, reads }).unplaced).toHaveLength(1);
  });

  it('knows the records declared to be nobody\u2019s', () => {
    const label = { ...row('labels', 'a', { id: 'l_1', text: 'Urgent' }), owner: null };
    const result = place({ id: 'l_1', text: 'Urgent' }, { known: [...a, ...b, label] });
    expect(result).toMatchObject({ seen: [], unplaced: [] });
  });
});
