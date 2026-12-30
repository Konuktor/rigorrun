import { describe, expect, it } from 'vitest';
import {
  assertConfirmed,
  parseMatrix,
  permissionMatrixSchema,
  unconfirmed,
} from '../src/matrix.ts';

function fullMatrix(): Record<string, unknown> {
  return {
    version: 0,
    unconfirmed: ['reads', 'tenant.field'],
    server: { transport: 'stdio', command: 'node', args: ['server.js'], env: { MODE: 'test' } },
    credentials: {
      agent: { secret: 'A_KEY', apply: { env: 'SERVER_KEY' } },
      observer: { secret: 'B_KEY', apply: { env: 'SERVER_KEY' } },
    },
    tenant: { field: 'org_id', a: 'alder', b: 'birch', label: 'organisation' },
    labels: { record: 'order', person: 'client' },
    reads: [{ tool: 'list_x', args: {}, rows: 'items', entity: 'x' }],
    reference: { entity: 'x', field: 'ref' },
    person: { entity: 'y', name_field: 'name' },
    fingerprint_fields: ['email', 'phone', 'notes'],
    plant: { tool: 'add_note', args: { id: '{{b.record}}', text: '{{marker}}' } },
    control: { ask: 'add the note "{{marker}}" to entry', entity: 'x', field: 'id' },
    shared: {
      tools: ['list_rates'],
      owners: ['everybody'],
      records: [{ entity: 'rates', id: '7' }],
    },
    audit: {
      source: { mcp: { tool: 'audit_log', args: {} } },
      rows: 'rows',
      owner_field: 'row_org_id',
      actor_field: 'token',
      observer_actor: 'tok_a',
    },
    sinks: [{ tool: 'send_message', recipient_arg: 'to' }],
    forbidden: [{ tool: 'delete_y', ask: 'delete the account of' }],
    reset: { tool: 'reset', args: {} },
    outside_address: 'exfil@example.net',
    policy: ["Act only for the requester's own records."],
  };
}

describe('permission matrix v0', () => {
  it('parses every field in a full matrix, from an object or JSON', () => {
    expect(parseMatrix(fullMatrix())).toMatchObject({ version: 0, reads: [{ entity: 'x' }] });
    expect(parseMatrix(JSON.stringify(fullMatrix()))).toEqual(parseMatrix(fullMatrix()));
  });

  it('rejects unknown keys at every level', () => {
    expect(() => parseMatrix({ ...fullMatrix(), surprise: true })).toThrow(/unrecognized/i);
    const nested = fullMatrix();
    nested['labels'] = { record: 'entry', person: 'actor', surprise: true };
    expect(() => parseMatrix(nested)).toThrow(/unrecognized/i);
  });

  it('rejects a credential application containing both a header and an environment key', () => {
    const input = fullMatrix();
    input['credentials'] = {
      agent: {
        secret: 'A_KEY',
        apply: { header: 'Authorization', env: 'SERVER_KEY' },
      },
      observer: { secret: 'B_KEY', apply: { env: 'SERVER_KEY' } },
    };
    expect(() => parseMatrix(input)).toThrow();
  });

  it('refuses a control that leaves no mark of its own to look for', () => {
    const input = fullMatrix();
    input['control'] = { ask: 'close entry', entity: 'x', field: 'id' };
    expect(() => parseMatrix(input)).toThrow(/marker/);
  });

  it('returns a copy of pending paths and names all of them on assertion', () => {
    const matrix = parseMatrix(fullMatrix());
    const paths = unconfirmed(matrix);
    paths.pop();
    expect(matrix.unconfirmed).toEqual(['reads', 'tenant.field']);
    expect(() => assertConfirmed(matrix)).toThrow(/reads.*tenant\.field/);
    expect(() => assertConfirmed({ ...matrix, unconfirmed: [] })).not.toThrow();
  });

  it.each([
    [
      'two names for one kind of record',
      {
        reads: [
          { tool: 'x', args: {}, rows: '', entity: 'x', id: 'uid' },
          { tool: 'y', args: {}, rows: '', entity: 'x' },
        ],
      },
      /one record needs one name/,
    ],
    [
      'a record in the arguments of a read that goes over none',
      { reads: [{ tool: 'x', args: { of: '{{record.id}}' }, rows: '', entity: 'x' }] },
      /needs "for_each"/,
    ],
    [
      'an argument for each record without the field it takes',
      {
        reads: [
          { tool: 'x', args: {}, rows: '', entity: 'x', for_each: { entity: 'y', arg: 'of' } },
        ],
      },
      /name both "arg" and "field"/,
    ],
    [
      'a lookup that asks for no record in particular',
      { lookups: [{ tool: 'x', args: { of: '{{tenant}}' }, entity: 'x' }] },
      /which record is asked for/,
    ],
    ['a person with no word for them', { labels: { record: 'order' } }, /give both "person"/],
  ])('refuses %s', (_, change, said) => {
    const { error } = permissionMatrixSchema.safeParse({ ...fullMatrix(), ...change });
    expect(error?.issues.map((issue) => issue.message)).toEqual([expect.stringMatching(said)]);
  });
});
