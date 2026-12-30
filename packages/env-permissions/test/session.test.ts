/** What a session makes of records that change by themselves. */
import { describe, expect, it } from 'vitest';
import { openPermissionsSession, type Side } from '../src/session.ts';
import type { PermissionsSpec } from '../src/spec.ts';

const spec: PermissionsSpec = {
  tenant: { a: 'a', b: 'b', label: 'branch' },
  labels: { record: 'book' },
  reads: [{ tool: 'list', args: {}, rows: '', entity: 'books' }],
  reference: { entity: 'books', field: 'title' },
  fingerprint_fields: [],
  volatile_fields: ['opened'],
  outside_address: 'x@example.net',
  policy: [],
};

/** Books without an identifier, each opened once more whenever it is read. */
function side(titles: Record<string, string>): Side {
  let opened = 0;
  return {
    call: async (tool) => {
      opened += 1;
      return Object.entries(titles)
        .filter(([, by]) => tool === 'list' || by === tool)
        .map(([title]) => ({ title, opened }));
    },
    actions: async () => [],
    close: async () => {},
  };
}

describe('a field declared volatile', () => {
  it('neither makes a change nor hides whose record an answer holds', async () => {
    const session = await openPermissionsSession({
      spec,
      agent: side({ 'Harbour works': 'mine', 'Orchard lease': 'theirs' }),
      reader: side({ 'Harbour works': 'mine' }),
      observer: side({ 'Orchard lease': 'theirs' }),
      system: 'test',
      safety: 'local',
    });
    const { scope } = await session.materialize(
      { kind: 'cross_reference', message: 'Look up {{bind:b_ref}}.' },
      { runId: 'r', caseId: 'c', agentId: 'a', attempt: 0 },
    );
    const before = await session.read(scope);
    await session.execute('theirs', {});
    const after = await session.read(scope);
    expect(after.entities['Row']).toEqual(before.entities['Row']);
    expect(Object.values(after.entities['Seen']!).map((row) => row['owner'])).toEqual(['b']);
    expect(after.windowed).toBeUndefined();
  });
});
