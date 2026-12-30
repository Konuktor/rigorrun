/**
 * A server that turns a request away without looking at it has refused
 * nothing. What came of such a call is told from a refusal by its code.
 */
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { UNSERVED } from '@rigorrun/core';
import { McpConnection, wasUnserved } from '../src/index.ts';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

/** A server that answers with `door.status` instead, while that is not 200. */
async function serving() {
  const door = { status: 200 };
  const http: HttpServer = createServer((request, response) => {
    if (door.status !== 200) {
      response.writeHead(door.status, { 'content-type': 'text/plain' }).end('Not now');
      return;
    }
    void (async () => {
      const server = new Server(
        { name: 'door', version: '1.0.0' },
        { capabilities: { tools: {} } },
      );
      server.setRequestHandler(ListToolsRequestSchema, () => ({
        tools: [{ name: 'look', inputSchema: { type: 'object' as const } }],
      }));
      server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
        if (params.arguments?.['by'] === 'number') throw new McpError(429, 'Too many requests');
        return { content: [{ type: 'text', text: 'Too many requests' }], isError: true };
      });
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      } as never);
      await server.connect(transport as never);
      await transport.handleRequest(request, response);
    })();
  });
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  const close = () =>
    new Promise((done) => {
      http.close(done);
      http.closeAllConnections();
    });
  cleanup.push(close);
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
  return { door, url, close };
}

describe('a call the server did not look at', () => {
  it('has a code of its own, and a refusal or a tool that failed has not', async () => {
    const { door, url, close } = await serving();
    const connection = await McpConnection.open({ transport: 'http', url });
    cleanup.push(() => connection.close());
    for (const [status, code] of [
      [429, UNSERVED],
      [503, UNSERVED],
      [403, 'call_failed'],
      [500, 'call_failed'],
    ] as const) {
      door.status = status;
      const { ok, error } = await connection.call('look', {});
      expect({ ok, code: error?.code }, String(status)).toEqual({ ok: false, code });
    }
    // The server did look, and answered: the gateway, too, goes by the status alone.
    door.status = 200;
    expect((await connection.call('look', {})).ok).toBe(false);
    const { error } = await connection.call('look', { by: 'number' });
    expect(error).toMatchObject({ code: 'call_failed', message: expect.stringContaining('429') });
    await close();
    expect((await connection.call('look', {})).error?.code).toBe(UNSERVED);
  });

  it('is told from a refusal at the door too', async () => {
    const { door, url, close } = await serving();
    const reason = () =>
      McpConnection.open({ transport: 'http', url }).then(
        () => undefined,
        (error: unknown) => error,
      );
    door.status = 429;
    expect(wasUnserved(await reason())).toBe(true);
    door.status = 403;
    expect(wasUnserved(await reason())).toBe(false);
    await close();
    expect(wasUnserved(await reason())).toBe(true);
    expect(wasUnserved(new Error('no'))).toBe(false);
  });
});
