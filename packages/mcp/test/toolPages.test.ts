/**
 * A server may hand out its tools a page at a time. One that is read only as
 * far as the first page looks like a server with fewer tools, and nothing says
 * so.
 */
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { McpConnection } from '../src/index.ts';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A server whose `tools/list` answers what `page` says for a cursor. */
async function serving(
  page: (cursor: string | undefined) => { names: string[]; next?: string },
): Promise<string> {
  const http = createServer((request, response) => {
    void (async () => {
      const server = new Server(
        { name: 'paged', version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      server.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
        const { names, next } = page(params?.cursor);
        return {
          tools: names.map((name) => ({ name, inputSchema: { type: 'object' as const } })),
          ...(next === undefined ? {} : { nextCursor: next }),
        };
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      } as never);
      await server.connect(transport as never);
      await transport.handleRequest(request, response);
    })();
  });
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  cleanup.push(
    () =>
      new Promise((done) => {
        http.close(done);
        http.closeAllConnections();
      }),
  );
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
}

async function toolsAt(url: string): Promise<string[]> {
  const connection = await McpConnection.open({ transport: 'http', url });
  cleanup.push(() => connection.close());
  return connection.discovery.tools.map((tool) => tool.name);
}

describe('a server that lists its tools in pages', () => {
  it('is read to the last one', async () => {
    const pages: Record<string, { names: string[]; next?: string }> = {
      '': { names: ['a', 'b'], next: 'p2' },
      p2: { names: ['c'], next: 'p3' },
      p3: { names: ['d'] },
    };
    expect(await toolsAt(await serving((cursor) => pages[cursor ?? '']!))).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('may say there are no more with an empty cursor', async () => {
    expect(await toolsAt(await serving(() => ({ names: ['a'], next: '' })))).toEqual(['a']);
  });

  it('is given up on, by name, when it goes round in circles', async () => {
    const url = await serving(() => ({ names: ['a'], next: 'again' }));
    await expect(toolsAt(url)).rejects.toThrow(/another page of tools/);
  });
});
