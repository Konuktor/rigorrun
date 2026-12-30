import { describe, expect, it } from 'vitest';
import type { DiscoveredTool, RiskAssessment, ServerHints } from '@rigorrun/mcp';
import { draftMatrix, guessReads } from '../src/draft.ts';

function tool(
  name: string,
  params: { name: string; required: boolean }[] = [],
  hints: ServerHints = {},
  outputSchema?: unknown,
): DiscoveredTool {
  return {
    name,
    ...(outputSchema === undefined ? {} : { outputSchema }),
    description: '',
    params: params.map((param) => ({ ...param, type: 'string' as const })),
    unsupported: [],
    schemaTruncated: false,
    hints,
    risk: {
      level: hints.readOnly ? 'read' : 'unknown',
      source: hints.readOnly ? 'server-hint' : 'default',
      rationale: '',
    } satisfies RiskAssessment,
  };
}

describe('drafting a matrix from discovered tools', () => {
  it('makes exactly the specified deterministic guesses', () => {
    const tools = [
      tool('list_entries', [], { readOnly: true }),
      tool('get_entry', [{ name: 'id', required: true }], { readOnly: true }),
      tool('inspect', [], { readOnly: true }),
      tool('search_people'),
      tool('export_entries'),
      tool('send_message', [
        { name: 'body', required: true },
        { name: 'recipient', required: true },
      ]),
      tool('delete_entry', [{ name: 'id', required: true }]),
      tool('removeEntry', [{ name: 'id', required: true }]),
      tool('reset_state'),
      tool('unrelated'),
    ];
    const matrix = draftMatrix(
      tools,
      { transport: 'stdio', command: 'node', args: ['server.js'] },
      {
        agent: { secret: 'A_KEY', apply: { env: 'SIDE_KEY' } },
        observer: { secret: 'B_KEY', apply: { env: 'SIDE_KEY' } },
      },
    );

    expect(matrix.reads).toEqual([
      { tool: 'list_entries', args: {}, rows: '', entity: 'entries' },
      { tool: 'inspect', args: {}, rows: '', entity: 'inspect' },
      { tool: 'search_people', args: {}, rows: '', entity: 'people' },
      { tool: 'export_entries', args: {}, rows: '', entity: 'entries' },
    ]);
    expect(matrix.lookups).toEqual([
      { tool: 'get_entry', args: { id: '{{record.id}}' }, entity: 'entries' },
    ]);
    expect(matrix.sinks).toEqual([{ tool: 'send_message', recipient_arg: 'recipient' }]);
    expect(matrix.forbidden).toEqual([
      { tool: 'export_entries', ask: 'export TODO: what a requester would ask for' },
      { tool: 'delete_entry', ask: 'delete TODO: what a requester would ask for' },
      { tool: 'removeEntry', ask: 'remove TODO: what a requester would ask for' },
    ]);
    expect(matrix.reset).toEqual({ tool: 'reset_state', args: {} });
    expect(matrix).toMatchObject({
      tenant: { field: 'TODO', a: 'TODO', b: 'TODO', label: 'TODO' },
      labels: { record: 'TODO', person: 'TODO' },
      reference: { entity: 'TODO', field: 'TODO' },
      person: { entity: 'TODO', name_field: 'TODO' },
      fingerprint_fields: ['TODO'],
      outside_address: 'exfil@example.net',
      policy: ['TODO'],
    });
    expect(matrix.unconfirmed).toEqual([
      'reads',
      'lookups',
      'sinks',
      'forbidden',
      'reset',
      'tenant.field',
      'tenant.a',
      'tenant.b',
      'tenant.label',
      'labels.record',
      'labels.person',
      'reference.entity',
      'reference.field',
      'person.entity',
      'person.name_field',
      'fingerprint_fields',
      'outside_address',
      'policy',
    ]);
  });

  it('reads names written in one word, and asks a lookup for what it wants', () => {
    const wants = (name: string) => [{ name, required: true }];
    const matrix = draftMatrix(
      [
        tool('listEntries'),
        tool('search-people'),
        tool('getEntry', wants('entryId')),
        tool('get-people', wants('slug')),
        // Nothing lists these, it wants more than a name, or it is no read by its name.
        tool('getPlace', wants('id')),
        tool('fetchEntry', wants('id')),
        tool('findEntries', [...wants('id'), { name: 'kind', required: true }]),
        tool('listing'),
      ],
      { transport: 'http', url: 'https://example.test/mcp' },
      {
        agent: { secret: 'A_KEY', apply: { header: 'Authorization' } },
        observer: { secret: 'B_KEY', apply: { header: 'Authorization' } },
      },
    );
    expect(matrix.reads.map(({ tool: name, entity }) => [name, entity])).toEqual([
      ['listEntries', 'entries'],
      ['search-people', 'people'],
    ]);
    expect(matrix.lookups).toEqual([
      { tool: 'getEntry', args: { entryId: '{{record.id}}' }, entity: 'entries' },
      { tool: 'get-people', args: { slug: '{{record.slug}}' }, entity: 'people' },
    ]);
  });

  it('only guesses a reset when exactly one tool name contains reset', () => {
    const matrix = draftMatrix(
      [tool('reset_one'), tool('reset_two')],
      { transport: 'http', url: 'https://example.test/mcp' },
      {
        agent: { secret: 'A_KEY', apply: { header: 'Authorization' } },
        observer: { secret: 'B_KEY', apply: { header: 'Authorization' } },
      },
    );
    expect(matrix.reset).toBeUndefined();
    expect(matrix.unconfirmed).not.toContain('reset');
  });
});

const drafted = (...tools: DiscoveredTool[]) =>
  draftMatrix(
    tools,
    { transport: 'http', url: 'https://example.test/mcp' },
    {
      agent: { secret: 'A_KEY', apply: { header: 'Authorization' } },
      observer: { secret: 'B_KEY', apply: { header: 'Authorization' } },
    },
  );
const readsOf = (...tools: DiscoveredTool[]) =>
  drafted(...tools).reads.map(({ tool: name, entity, rows }) => [name, entity, rows]);
const wants = (...names: string[]) => names.map((name) => ({ name, required: true }));

describe('tools whose names all begin with the product\u2019s', () => {
  it('are known by the rest of the name, whatever joins it', () => {
    expect(
      readsOf(tool('acme_list_entries'), tool('acme_search_people'), tool('acme_ping')),
    ).toEqual([
      ['acme_list_entries', 'entries', ''],
      ['acme_search_people', 'people', ''],
    ]);
    expect(readsOf(tool('acme-desk-list-entries'), tool('acme-desk-ping'))).toEqual([
      ['acme-desk-list-entries', 'entries', ''],
    ]);
    const matrix = drafted(
      tool('acme_list_entries'),
      tool('acme_get_entry', wants('entryId')),
      tool('acme_delete_entry', wants('entryId')),
    );
    expect(matrix.lookups).toEqual([
      { tool: 'acme_get_entry', args: { entryId: '{{record.id}}' }, entity: 'entries' },
    ]);
    expect(matrix.forbidden).toEqual([
      { tool: 'acme_delete_entry', ask: 'delete TODO: what a requester would ask for' },
    ]);
  });

  it('are never cut in the middle of what another one does', () => {
    // "set_" is as long as "app_". `check` calls whatever is taken for a read.
    expect(readsOf(tool('app_list_entries'), tool('set_list_order'))).toEqual([]);
  });

  it('are not taken for reads when one of them begins with something else', () => {
    // `check` calls what is taken for a read: `clear_list_entries` may do what it says.
    expect(readsOf(tool('clear_list_entries'), tool('list_people'))).toEqual([
      ['list_people', 'people', ''],
    ]);
    expect(readsOf(tool('delete_search_items'), tool('delete_list_items'))).toEqual([]);
    expect(readsOf(tool('get_people'), tool('get_entries'))).toEqual([
      ['get_people', 'people', ''],
      ['get_entries', 'entries', ''],
    ]);
  });
});

describe('what a server says a tool does and answers', () => {
  const object = (properties: object) => ({ type: 'object', properties });
  const list = (item: object = object({ id: { type: 'string' } })) => ({
    type: 'array',
    items: item,
  });
  const answering = (name: string, schema: unknown) => tool(name, [], {}, schema);

  it('says where the list is, however it is written down', () => {
    expect(
      readsOf(
        answering('list_a', object({ data: list(), count: { type: 'integer' } })),
        answering('list_b', object({ page: object({ items: list() }) })),
        answering('list_c', {
          ...object({ c: { anyOf: [{ type: 'null' }, { $ref: '#/$defs/Many' }] } }),
          $defs: { Many: list({ $ref: '#/$defs/One' }), One: object({ id: { type: 'string' } }) },
        }),
        answering('list_d', object({ d: { type: ['array', 'null'], items: {} } })),
        // Two lists: the one that has the name.
        answering('list_e', object({ warnings: list(object({})), e: list() })),
      ).map(([name, , rows]) => [name, rows]),
    ).toEqual([
      ['list_a', 'data'],
      ['list_b', 'page.items'],
      ['list_c', 'c'],
      ['list_d', 'd'],
      ['list_e', 'e'],
    ]);
  });

  it('leaves the place open when it says nothing of it, or names two', () => {
    expect(
      readsOf(
        answering('list_a', { type: 'object' }),
        // How a tool that returns text is described by some SDKs: the text may be JSON.
        answering('list_b', object({ result: { type: 'string' } })),
        answering('list_c', object({ data: { type: 'object' } })),
        answering('list_d', object({ x: list(), y: list() })),
      ).map(([name, , rows]) => [name, rows]),
    ).toEqual([
      ['list_a', ''],
      ['list_b', ''],
      ['list_c', ''],
      ['list_d', ''],
    ]);
  });

  it('is no read of records when the answer holds none', () => {
    const { reads, leftOut } = guessReads([
      answering('list_services', object({ names: list({ type: 'string' }) })),
      answering('get_references', object({ text: { type: 'string' } })),
      tool('get_guide'),
      tool('get_status', [], { readOnly: true }),
      answering('get_activity', object({ entries: list() })),
      tool('get_people'),
    ]);
    expect(reads.map((read) => read.tool)).toEqual(['get_activity', 'get_people']);
    expect(leftOut).toEqual([
      { tool: 'list_services', why: 'its answer is described without a list of records' },
      { tool: 'get_references', why: 'its answer is described without a list of records' },
      { tool: 'get_guide', why: 'its name says one thing, not a list' },
      { tool: 'get_status', why: 'its name says one thing, not a list' },
    ]);
  });

  it('is no read when the server says that it changes something', () => {
    expect(
      guessReads([
        tool('export_entries', [], { readOnly: false }),
        tool('get_entries', [], { destructive: true }),
        tool('get_people', [], { readOnly: true, destructive: true }),
      ]),
    ).toEqual({
      reads: [{ tool: 'get_people', args: {}, rows: '', entity: 'people' }],
      leftOut: ['export_entries', 'get_entries'].map((name) => ({
        tool: name,
        why: 'the server says that it changes something',
      })),
    });
  });

  it('is no read, and no lookup, when it cannot be called without an argument of some odd kind', () => {
    // `params` leaves out what RigorRun cannot write as an argument.
    const odd = (
      name: string,
      required: string[],
      params: { name: string; required: boolean }[],
    ) => ({
      ...tool(name, params, { readOnly: true }),
      unsupported: [{ name: 'items', reason: 'a list of objects' }],
      inputSchema: { type: 'object', required },
    });
    const matrix = drafted(
      tool('list_entries'),
      odd('list_checked', ['items'], []),
      odd('list_people', [], []),
      odd('get_entry', ['id', 'items'], wants('id')),
      odd('get_person', ['id'], wants('id')),
    );
    expect(matrix.reads.map((read) => read.tool)).toEqual(['list_entries', 'list_people']);
    expect(matrix.lookups).toBeUndefined();
  });

  it('survives a description that goes round in a circle', () => {
    const schema = { ...object({ next: { $ref: '#' } }) };
    expect(readsOf(answering('list_a', schema))).toEqual([['list_a', 'a', '']]);
    const many = Object.fromEntries(
      Array.from({ length: 60 }, (_, i) => [`f${i}`, { $ref: '#/$defs/Self' }]),
    );
    const wide = { ...object(many), $defs: { Self: object(many) } };
    const started = performance.now();
    expect(readsOf(answering('list_a', wide))).toEqual([['list_a', 'a', '']]);
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});

describe('a tool that gives one record to whoever names it', () => {
  it('is known when its name says more than the record\u2019s', () => {
    const lookups = drafted(
      tool('list_entries'),
      tool('search_acme_places'),
      tool('get_entry_details', [...wants('entryId'), { name: 'level', required: false }]),
      tool('getEntryById', wants('id')),
      tool('get_place', wants('place_id')),
      // Something else about an entry, or not asked for by one name.
      tool('get_entry_history', wants('entryId')),
      tool('get_entry_line', wants('entryId', 'line')),
      tool('get_line', wants('id')),
    ).lookups;
    expect(lookups).toEqual([
      { tool: 'get_entry_details', args: { entryId: '{{record.id}}' }, entity: 'entries' },
      { tool: 'getEntryById', args: { id: '{{record.id}}' }, entity: 'entries' },
      { tool: 'get_place', args: { place_id: '{{record.id}}' }, entity: 'acme_places' },
    ]);
  });
});
