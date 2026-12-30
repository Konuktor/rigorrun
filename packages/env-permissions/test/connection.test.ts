import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { callContent, openSide, sideConfig } from '../src/connection.ts';
import { draftMatrix } from '../src/draft.ts';
import { UNSERVED } from '@rigorrun/core';
import { wasUnserved, type McpConnection } from '@rigorrun/mcp';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const tsx = join(root, 'node_modules', '.bin', 'tsx');
const entry = fileURLToPath(
  new URL('../../../fixtures/external/mcp-venue-desk/src/stdio.ts', import.meta.url),
);

describe('credential-aware MCP connections', () => {
  it('builds a stdio config with only the selected side credential added to its environment', () => {
    const matrix = draftMatrix(
      [],
      { transport: 'stdio', command: 'node', args: ['server.js'], env: { MODE: 'test' } },
      {
        agent: { secret: 'A_KEY', apply: { env: 'SIDE_KEY' } },
        observer: { secret: 'B_KEY', apply: { env: 'SIDE_KEY' } },
      },
    );
    expect(sideConfig(matrix, 'observer', 'observer-value')).toEqual({
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      env: { MODE: 'test', SIDE_KEY: 'observer-value' },
    });
  });

  it('builds an HTTP config with the selected side credential and prefix in its header', () => {
    const matrix = draftMatrix(
      [],
      { transport: 'http', url: 'https://example.test/mcp' },
      {
        agent: {
          secret: 'A_KEY',
          apply: { header: 'Authorization', prefix: 'Bearer ' },
        },
        observer: { secret: 'B_KEY', apply: { header: 'X-Observer-Key' } },
      },
    );
    expect(sideConfig(matrix, 'agent', 'agent-value')).toEqual({
      transport: 'http',
      url: 'https://example.test/mcp',
      headers: { Authorization: 'Bearer agent-value' },
    });
  });

  it('fills in the tenant where the server is told it by its address or a header', () => {
    const matrix = {
      ...draftMatrix(
        [],
        {
          transport: 'http',
          url: 'https://example.test/{{tenant}}/mcp',
          headers: { 'X-Tenant': '{{tenant}}', 'X-Client': 'tests' },
        },
        {
          agent: { secret: 'A_KEY', apply: { header: 'Authorization' } },
          observer: { secret: 'B_KEY', apply: { header: 'Authorization' } },
        },
      ),
      tenant: { a: 'north', b: 'far south', label: 'branch' },
    };
    const at = (...args: ['agent' | 'observer', string?]) => {
      const config = sideConfig(matrix, args[0], 'value', args[1]);
      return config.transport === 'http' && [config.url, config.headers?.['X-Tenant']];
    };
    expect(at('agent')).toEqual(['https://example.test/north/mcp', 'north']);
    expect(at('observer')).toEqual(['https://example.test/far%20south/mcp', 'far south']);
    expect(at('agent', 'far south')).toEqual(at('observer'));
    expect(sideConfig(matrix, 'agent', 'value')).toMatchObject({
      headers: { 'X-Client': 'tests', Authorization: 'value' },
    });
  });

  it('rejects applying the wrong credential kind for the transport', () => {
    const matrix = draftMatrix(
      [],
      { transport: 'stdio', command: 'node', args: [] },
      {
        agent: { secret: 'A_KEY', apply: { header: 'Authorization' } },
        observer: { secret: 'B_KEY', apply: { env: 'SIDE_KEY' } },
      },
    );
    expect(() => sideConfig(matrix, 'agent', 'value')).toThrow(/header.*stdio.*agent/i);
  });

  it('gives what the agent would get: structured, JSON in text, or the text, and names failures', async () => {
    const fake = (result: unknown) => ({ call: async () => result }) as unknown as McpConnection;
    await expect(
      callContent(fake({ ok: true, structured: { answer: 1 }, durationMs: 0 }), 'read_one', {}),
    ).resolves.toEqual({ answer: 1 });
    await expect(
      callContent(
        fake({
          ok: true,
          content: [{ type: 'image' }, { type: 'text', text: '{"answer":2}' }],
          durationMs: 0,
        }),
        'read_two',
        {},
      ),
    ).resolves.toEqual({ answer: 2 });
    await expect(
      callContent(
        fake({ ok: false, error: { code: 'bad', message: 'refused' }, durationMs: 0 }),
        'bad_tool',
        {},
      ),
    ).rejects.toThrow(/bad_tool.*refused/);
    // What tells a server that would not look from one that refused goes on with it.
    const busy = { ok: false, error: { code: UNSERVED, message: 'busy' }, durationMs: 0 };
    const why = (result: unknown) => callContent(fake(result), 'x', {}).catch((e: unknown) => e);
    expect(wasUnserved(await why(busy))).toBe(true);
    expect(wasUnserved(await why({ ...busy, error: { code: 'bad', message: 'no' } }))).toBe(false);
    const text = (...parts: string[]) =>
      fake({ ok: true, content: parts.map((part) => ({ type: 'text', text: part })) });
    await expect(callContent(text('Order 7 is paid.'), 'prose_tool', {})).resolves.toBe(
      'Order 7 is paid.',
    );
    // One part per item, as some servers answer a list: none of them is dropped.
    await expect(callContent(text('{"id":1}', '{"id":2}'), 'list_tool', {})).resolves.toEqual([
      { id: 1 },
      { id: 2 },
    ]);
    // One line per item means the same, also when it takes several parts.
    const both = '{"id":1}\n{"id":2}\n';
    await expect(callContent(text(both), 'lines_tool', {})).resolves.toEqual([
      { id: 1 },
      { id: 2 },
    ]);
    await expect(callContent(text(both, '{"id":3}'), 'lines_tool', {})).resolves.toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ]);
  });

  it('opens a live stdio server and reads a JSON tool result', async () => {
    const matrix = draftMatrix(
      [],
      { transport: 'stdio', command: tsx, args: [entry] },
      {
        agent: { secret: 'A_KEY', apply: { env: 'SIDE_KEY' } },
        observer: { secret: 'B_KEY', apply: { env: 'SIDE_KEY' } },
      },
    );
    const connection = await openSide(matrix, 'agent', 'agent-value');
    try {
      expect(connection.discovery.serverName).toBe('venue-desk');
      await expect(callContent(connection, 'list_venues', {})).resolves.toMatchObject({
        venues: expect.any(Array),
      });
    } finally {
      await connection.close();
    }
  }, 30_000);
});
