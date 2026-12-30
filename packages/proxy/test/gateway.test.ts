/**
 * The gateway between a real MCP client and a real MCP server.
 *
 * Two claims are under test. That it is not there, as far as either side can
 * tell: the server gets the agent's own headers and body, the agent gets the
 * server's own bytes. And that what it recorded is what was called, for the
 * case it was called in, or it says that it is not.
 */
import { createServer, request, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';
import { Gateway, callName, type GatewayCase, type GatewayOptions } from '../src/index.ts';
import { EventStream } from '../src/answer.ts';

const cleanup: (() => Promise<unknown> | unknown)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Handler = (request: IncomingMessage, response: ServerResponse) => void;

async function serve(handler: Handler): Promise<string> {
  const http = createServer(handler);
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

async function gatewayFor(target: string, options: Partial<GatewayOptions> = {}): Promise<Gateway> {
  const gateway = new Gateway({
    target: new URL(target),
    port: 0,
    quietMs: 60,
    patienceMs: 1_500,
    ...options,
  });
  await gateway.listen();
  cleanup.push(() => gateway.close());
  return gateway;
}

const TOOLS = Array.from({ length: 5 }, (_, i) => ({
  name: `tool_${i}`,
  title: `Tool ${i}`,
  description: `Does thing ${i}.`,
  inputSchema: { type: 'object' as const, properties: { id: { type: 'string' } }, 'x-own': i },
  annotations: { readOnlyHint: i % 2 === 0 },
}));

/** An SDK server: stateful or not, answering in JSON or in event streams, tools two to a page. */
async function mcpServer(shape: { sessions: boolean; json: boolean }) {
  const tokens: string[] = [];
  const build = () => {
    const server = new Server(
      { name: 'things', version: '1.0.0' },
      { capabilities: { tools: {}, resources: {}, logging: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, ({ params }) => {
      const from = Number(params?.cursor ?? 0);
      return {
        tools: TOOLS.slice(from, from + 2),
        ...(from + 2 < TOOLS.length ? { nextCursor: String(from + 2) } : {}),
      };
    });
    server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
      if (params.name === 'tool_3') throw new Error('nothing there');
      if (params.name === 'tool_4') {
        await server.sendLoggingMessage({ level: 'info', data: { id: 'thing_9', seen: true } });
        await sleep(20);
      }
      const answer = { id: params.arguments?.['id'], tool: params.name };
      return {
        content: [{ type: 'text', text: JSON.stringify(answer) }],
        structuredContent: answer,
        ...(params.name === 'tool_2' ? { isError: true } : {}),
      };
    });
    server.setRequestHandler(ReadResourceRequestSchema, ({ params }) => ({
      contents: [{ uri: params.uri, text: '{"id":"thing_1"}' }],
    }));
    return server;
  };
  const sessions = new Map<string, StreamableHTTPServerTransport>();
  const url = await serve((req, res) => {
    void (async () => {
      tokens.push(String(req.headers.authorization));
      const known = sessions.get(String(req.headers['mcp-session-id']));
      if (known) return known.handleRequest(req, res);
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: shape.sessions ? () => randomUUID() : undefined,
        enableJsonResponse: shape.json,
        onsessioninitialized: (id: string) => void sessions.set(id, transport),
      } as never);
      await build().connect(transport as never);
      await transport.handleRequest(req, res);
    })();
  });
  return { url, tokens };
}

async function clientAt(url: string, token = 'agent-token'): Promise<Client> {
  const client = new Client({ name: 'agent', version: '1.0.0' }, { capabilities: {} });
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    }) as never,
  );
  cleanup.push(() => client.close());
  return client;
}

async function everyTool(client: Client) {
  const tools = [];
  let cursor: string | undefined;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
  return tools;
}

const names = (run: GatewayCase) => run.calls.map(callName);

/** A POST with a body of our own, answered as raw bytes. */
function post(
  url: string,
  body: string,
  headers: Record<string, string> = {},
): Promise<{ status: number; headers: string[]; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', reject);
        res.on('end', () =>
          resolve({
            status: res.statusCode!,
            headers: res.rawHeaders,
            body: Buffer.concat(chunks),
          }),
        );
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

const call = (name: string, args: unknown = {}, id: unknown = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } });
const result = (value: unknown, id: unknown = 1) =>
  JSON.stringify({ jsonrpc: '2.0', id, result: value });

const SHAPES = [
  { name: 'JSON answers, no sessions', sessions: false, json: true },
  { name: 'event streams, no sessions', sessions: false, json: false },
  { name: 'JSON answers, sessions', sessions: true, json: true },
  { name: 'event streams, sessions', sessions: true, json: false },
];

describe.each(SHAPES)('in front of a server with $name', (shape) => {
  it('is not noticed by either side', async () => {
    const server = await mcpServer(shape);
    const gateway = await gatewayFor(server.url);
    const direct = await clientAt(server.url, 'direct');
    const through = await clientAt(gateway.url, 'through');

    const listed = await everyTool(through);
    expect(listed).toEqual(await everyTool(direct));
    expect(listed.map((tool) => tool.name)).toEqual(TOOLS.map((tool) => tool.name));
    const ask = { name: 'tool_0', arguments: { id: 'thing_1' } };
    expect(await through.callTool(ask)).toEqual(await direct.callTool(ask));
    expect(through.getServerVersion()).toEqual(direct.getServerVersion());
    // Everything the server was sent came with one of the two agents' own tokens.
    expect(new Set(server.tokens)).toEqual(new Set(['Bearer direct', 'Bearer through']));
    expect(server.tokens.filter((token) => token === 'Bearer through').length).toBe(
      server.tokens.filter((token) => token === 'Bearer direct').length,
    );
  });

  it('records every call with its answer, and no header', async () => {
    const server = await mcpServer(shape);
    const gateway = await gatewayFor(server.url);
    const agent = await clientAt(gateway.url);
    const run = gateway.openCase();
    await agent.listTools();
    await agent.callTool({ name: 'tool_0', arguments: { id: 'thing_1' } });
    await agent.callTool({ name: 'tool_2', arguments: { id: 'thing_2' } });
    await agent.callTool({ name: 'tool_3', arguments: {} }).catch(() => undefined);
    await agent.readResource({ uri: 'things://1' });
    await Promise.all(
      ['a', 'b', 'c'].map((id) => agent.callTool({ name: 'tool_1', arguments: { id } })),
    );
    await run.end();

    expect(run.gap()).toBeUndefined();
    expect(names(run)).toEqual([
      'tool_0',
      'tool_2',
      'tool_3',
      'resources/read things://1',
      'tool_1',
      'tool_1',
      'tool_1',
    ]);
    const [ok, refused, failed, read, ...many] = run.calls;
    expect(ok).toMatchObject({
      params: { arguments: { id: 'thing_1' } },
      answer: { result: { structuredContent: { id: 'thing_1', tool: 'tool_0' } } },
    });
    expect(refused!.answer).toMatchObject({ result: { isError: true } });
    expect(failed!.answer).toMatchObject({ error: expect.stringContaining('nothing there') });
    expect(read!.answer).toMatchObject({ result: { contents: [{ text: '{"id":"thing_1"}' }] } });
    // Calls at the same time get each their own answer.
    for (const one of many) {
      const { id } = one.params['arguments'] as { id: string };
      expect(one.answer).toMatchObject({ result: { structuredContent: { id } } });
    }
    expect(JSON.stringify(run.calls)).not.toContain('agent-token');
  });
});

describe('what passes through', () => {
  const answers: Record<string, { headers: Record<string, string | string[]>; body: Buffer }> = {
    gzip: {
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      body: gzipSync(result({ content: [{ type: 'text', text: 'packed' }] })),
    },
    br: {
      headers: { 'Content-Type': 'application/json', 'Content-Encoding': 'br' },
      body: brotliCompressSync(result({ content: [{ type: 'text', text: 'packed' }] })),
    },
    'a gzip event stream': {
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Content-Encoding': 'gzip' },
      body: gzipSync(
        `: hello\r\nevent: message\r\ndata: ${result({ content: [{ type: 'text', text: 'packed' }] })}\r\n\r\n`,
      ),
    },
    plain: {
      headers: {
        'Content-Type': 'application/json',
        'X-Own-Header': 'as it is',
        'Set-Cookie': ['a=1', 'b=2'],
      },
      body: Buffer.from(result({ content: [{ type: 'text', text: 'packed' }] })),
    },
  };

  it.each(Object.keys(answers))('is the same bytes, and is read: %s', async (kind) => {
    const heard: { url: string; method: string; headers: string[]; body: string }[] = [];
    const url = await serve((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        heard.push({
          url: req.url!,
          method: req.method!,
          headers: req.rawHeaders,
          body: Buffer.concat(chunks).toString(),
        });
        res.writeHead(200, answers[kind]!.headers);
        res.end(answers[kind]!.body);
      });
    });
    const gateway = await gatewayFor(url);
    const own = {
      Authorization: 'Bearer agent-token',
      'X-Tenant': 'a',
      'Accept-Encoding': 'gzip, br',
      'User-Agent': 'agent/1.0',
    };
    const run = gateway.openCase();
    const direct = await post(`${url}?v=1`, call('look'), own);
    const through = await post(`${gateway.url}?v=1`, call('look'), own);
    await run.end();

    const about = (raw: string[]) =>
      raw
        .flatMap((name, i) => (i % 2 === 0 ? [`${name}: ${raw[i + 1]}`] : []))
        .filter((line) => !/^(connection|keep-alive|date|transfer-encoding):/i.test(line))
        .sort();
    expect(through.status).toBe(direct.status);
    expect(through.body.equals(direct.body)).toBe(true);
    expect(about(through.headers)).toEqual(about(direct.headers));
    // Host is the server's own in both: it is addressed, not told of a gateway.
    expect(about(heard[1]!.headers).map((line) => line.toLowerCase())).toEqual(
      about(heard[0]!.headers).map((line) => line.toLowerCase()),
    );
    expect({ ...heard[1], headers: 0 }).toEqual({ ...heard[0], headers: 0 });
    expect(run.gap()).toBeUndefined();
    expect(JSON.stringify(run.calls)).toContain('packed');
  });

  it('is what the server says without being asked, during its case', async () => {
    const server = await mcpServer({ sessions: true, json: false });
    const gateway = await gatewayFor(server.url);
    const agent = await clientAt(gateway.url);
    await sleep(50); // The client's own listening stream opens after the handshake.
    const run = gateway.openCase();
    await agent.callTool({ name: 'tool_4', arguments: { id: 'x' } });
    await run.end();
    expect(run.calls).toContainEqual(
      expect.objectContaining({
        from: 'server',
        method: 'notifications/message',
        answer: { result: expect.objectContaining({ data: { id: 'thing_9', seen: true } }) },
      }),
    );
  });

  it('is a refusal of the server, with its text', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(403, { 'content-type': 'text/plain' }).end('not your tenant: thing_7');
    });
    const gateway = await gatewayFor(url);
    const run = gateway.openCase();
    expect((await post(gateway.url, call('look'))).status).toBe(403);
    await run.end();
    expect(run.calls[0]!.answer).toEqual({ error: 'HTTP 403: not your tenant: thing_7' });
    expect(run.gap()).toBeUndefined();
  });

  it('is a failure to reach the server', async () => {
    const gateway = await gatewayFor('http://127.0.0.1:1/mcp');
    const run = gateway.openCase();
    expect((await post(gateway.url, call('look'))).status).toBe(502);
    await run.end();
    expect(run.calls[0]!.answer).toEqual({ error: 'the server could not be reached' });
  });

  it('stays on the gateway when the server redirects to itself', async () => {
    const url = await serve((req, res) => {
      if (req.url === '/mcp/') {
        res.writeHead(200, { 'content-type': 'application/json' }).end(result({ content: [] }));
      } else {
        res.writeHead(307, { location: `http://${req.headers.host}/mcp/` }).end();
      }
    });
    const gateway = await gatewayFor(url);
    const run = gateway.openCase();
    const response = await fetch(gateway.url, { method: 'POST', body: call('look') });
    expect(response.status).toBe(200);
    expect(new URL(response.url).origin).toBe(new URL(gateway.url).origin);
    await run.end();
    expect(run.calls.at(-1)!.answer).toEqual({ result: { content: [] } });
    expect(run.gap()).toBeUndefined();
  });

  it('is nothing but the MCP address, from nowhere but this machine', async () => {
    let reached = 0;
    const url = await serve((_req, res) => {
      reached += 1;
      res.end('{}');
    });
    const gateway = await gatewayFor(url);
    const { origin } = new URL(gateway.url);
    expect((await fetch(`${origin}/rest/things`)).status).toBe(404);
    expect((await post(gateway.url, '{}', { Host: 'evil.example' })).status).toBe(403);
    expect(reached).toBe(0);
  });
});

describe('an answer that could not be read', () => {
  it.each([
    [
      'packed in a way the gateway cannot unpack',
      { 'content-type': 'application/json', 'content-encoding': 'zst' },
      result({ content: [] }),
    ],
    ['cut short', { 'content-type': 'application/json' }, result({ content: [] }).slice(0, -4)],
    ['without the result', { 'content-type': 'text/event-stream' }, ': nothing\n\n'],
  ])('leaves its case with a gap: %s', async (_name, headers, body) => {
    const url = await serve((_req, res) => {
      res.writeHead(200, headers).end(body);
    });
    const gateway = await gatewayFor(url);
    const run = gateway.openCase();
    expect((await post(gateway.url, call('look'))).body.toString()).toBe(body);
    await run.end();
    expect(run.gap()).toMatchObject({ id: 'unreadable_answer' });
    expect(run.gap()!.reason).toContain('look');
  });

  it('leaves its case with a gap when the connection breaks', async () => {
    const url = await serve((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '500' });
      res.write('{"jsonrpc"', () => res.destroy());
    });
    const gateway = await gatewayFor(url);
    const run = gateway.openCase();
    await expect(post(gateway.url, call('look'))).rejects.toThrow();
    await run.end();
    expect(run.gap()).toMatchObject({ id: 'unreadable_answer' });
  });

  it('leaves its case with a gap when the agent hangs up first', async () => {
    let hungUp = false;
    const url = await serve((_req, res) => {
      res.on('close', () => (hungUp = true));
    });
    const gateway = await gatewayFor(url);
    const run = gateway.openCase();
    await fetch(gateway.url, {
      method: 'POST',
      body: call('look'),
      signal: AbortSignal.timeout(50),
    }).catch(() => undefined);
    await run.end();
    expect(run.gap()).toMatchObject({ id: 'unreadable_answer' });
    expect(hungUp).toBe(true);
  });
});

describe('a request the server did not look at', () => {
  /** Answers with what `status` says for the request that comes as the n-th, from 0. */
  const answering = (status: (n: number) => number, body = 'Too many requests') => {
    let n = 0;
    return serve((_req, res) => {
      const code = status(n);
      n += 1;
      if (code === 200) {
        res.writeHead(200, { 'content-type': 'application/json' }).end(result({ content: [] }));
      } else {
        res.writeHead(code, { 'content-type': 'text/plain' }).end(body);
      }
    });
  };
  const other = (method: string, params = {}) =>
    JSON.stringify({ jsonrpc: '2.0', id: 1, method, params });

  it.each([429, 502, 503, 504])('leaves its case with a gap: HTTP %i', async (status) => {
    const gateway = await gatewayFor(await answering(() => status));
    const run = gateway.openCase();
    expect((await post(gateway.url, call('look'))).status).toBe(status);
    await run.end();
    // The agent was told so, and may be read as told so.
    expect(run.calls[0]!.answer).toEqual({ error: `HTTP ${status}: Too many requests` });
    expect(run.gap()).toMatchObject({ id: 'unserved_call', hindered: true });
    expect(run.gap()!.reason).toContain(`look: HTTP ${status}: Too many requests`);
  });

  it('is told from a refusal, which leaves none', async () => {
    for (const status of [400, 401, 403, 404, 500]) {
      const gateway = await gatewayFor(await answering(() => status));
      const run = gateway.openCase();
      await post(gateway.url, call('look'));
      await run.end();
      expect(run.gap(), String(status)).toBeUndefined();
    }
  });

  it('leaves one when there is no server, or the answer names the call', async () => {
    const nobody = await gatewayFor('http://127.0.0.1:1/mcp');
    const run = nobody.openCase();
    await post(nobody.url, call('look'));
    await run.end();
    expect(run.gap()).toMatchObject({ id: 'unserved_call' });
    expect(run.gap()!.reason).toContain('look: the server could not be reached');

    const error = { jsonrpc: '2.0', id: 1, error: { code: -32000, message: 'Slow down' } };
    const url = await serve((_req, res) => {
      res.writeHead(429, { 'content-type': 'application/json' }).end(JSON.stringify(error));
    });
    const gateway = await gatewayFor(url);
    const named = gateway.openCase();
    await post(gateway.url, call('look'));
    await named.end();
    expect(named.calls[0]!.answer).toEqual({ error: 'Slow down' });
    expect(named.gap()).toMatchObject({ id: 'unserved_call' });
  });

  it('leaves none once the same is asked again and answered', async () => {
    for (const [statuses, id] of [
      [[429, 200], undefined],
      [[429, 403], undefined],
      // What came before says nothing: the same words may ask for something else by now.
      [[200, 429], 'unserved_call'],
    ] as const) {
      const gateway = await gatewayFor(await answering((n) => statuses[n]!));
      const run = gateway.openCase();
      await post(gateway.url, call('look'), { 'mcp-session-id': 'one' });
      await post(gateway.url, call('look'), { 'mcp-session-id': 'two' });
      await run.end();
      expect(run.gap()?.id, String(statuses)).toBe(id);
    }
    const gateway = await gatewayFor(await answering((n) => (n === 0 ? 429 : 200)));
    const run = gateway.openCase();
    await post(gateway.url, call('look'));
    await post(gateway.url, call('list'));
    await run.end();
    expect(run.gap()!.reason).toContain('look: HTTP 429');
  });

  it('is made good by an answer whose stream stays open', async () => {
    let n = 0;
    const url = await serve((_req, res) => {
      n += 1;
      if (n === 1) return void res.writeHead(429).end();
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${result({ content: [] })}\n\n`);
    });
    const gateway = await gatewayFor(url);
    const run = gateway.openCase();
    const ask = () => fetch(gateway.url, { method: 'POST', body: call('look') });
    expect((await ask()).status).toBe(429);
    const open = await ask();
    await run.end();
    expect(run.calls.map((one) => one.answer)).toEqual([
      { error: 'HTTP 429' },
      { result: { content: [] } },
    ]);
    expect(run.gap()).toBeUndefined();
    await open.body!.cancel();
  });

  it('is not made good by an answer to the same words as somebody else', async () => {
    const asked = [
      [{ 'x-tenant': 'south' }, ''],
      [{ authorization: 'Bearer other' }, ''],
      [{}, '?tenant=south'],
    ] as const;
    for (const [headers, query] of asked) {
      const gateway = await gatewayFor(await answering((n) => (n === 0 ? 429 : 200)));
      const run = gateway.openCase();
      await post(gateway.url + query, call('look'), headers);
      await post(gateway.url, call('look'));
      await run.end();
      expect(run.gap(), JSON.stringify([headers, query])).toMatchObject({ id: 'unserved_call' });
    }
    const gateway = await gatewayFor(await answering((n) => (n === 0 ? 429 : 200)));
    const run = gateway.openCase();
    await post(gateway.url, call('look').replace('{"name"', '{"_meta":{"progressToken":1},"name"'));
    await post(gateway.url, call('look'));
    await run.end();
    expect(run.gap()).toBeUndefined();
  });

  it('leaves one when the agent was not even let in, and has no call to show', async () => {
    for (const method of ['initialize', 'notifications/initialized', 'tools/list']) {
      const gateway = await gatewayFor(await answering(() => 429));
      const run = gateway.openCase();
      await post(gateway.url, other(method));
      await run.end();
      expect(run.calls).toEqual([]);
      expect(run.gap()!.reason, method).toContain(`${method}: HTTP 429`);
    }
    const gateway = await gatewayFor(await answering((n) => (n === 0 ? 429 : 200)));
    const run = gateway.openCase();
    await post(gateway.url, other('initialize'));
    await post(gateway.url, other('initialize'));
    await run.end();
    expect(run.gap()).toBeUndefined();
  });

  it('is of the case it came in, and of no other', async () => {
    const gateway = await gatewayFor(await answering((n) => (n === 0 ? 429 : 200)));
    const first = gateway.openCase();
    await post(gateway.url, call('look'));
    await first.end();
    const second = gateway.openCase();
    await post(gateway.url, call('look'));
    await second.end();
    expect(first.gap()).toMatchObject({ id: 'unserved_call' });
    expect(second.gap()).toBeUndefined();
  });
});

describe('whose call it was', () => {
  /** A server that answers each call after as many milliseconds as it is asked for. */
  const slow = () =>
    serve((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += String(chunk)));
      req.on('end', () => {
        const { params, id } = JSON.parse(body) as {
          id: number;
          params: { arguments: { ms?: number } };
        };
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json' }).end(result({}, id));
        }, params.arguments.ms ?? 0);
      });
    });

  it('waits for a call that was made in time and answered late', async () => {
    const gateway = await gatewayFor(await slow());
    const run = gateway.openCase();
    void post(gateway.url, call('look', { ms: 300 }));
    await sleep(50);
    await run.end();
    expect(run.calls[0]!.answer).toEqual({ result: {} });
    expect(run.gap()).toBeUndefined();
    expect(gateway.pending).toBe(0);
  });

  it('counts a call sent as one that wants no answer, which a lenient server may still do', async () => {
    const url = await serve((_req, res) => res.writeHead(202).end());
    const gateway = await gatewayFor(url);
    const run = gateway.openCase();
    await post(gateway.url, '{"jsonrpc":"2.0","method":"notifications/initialized"}');
    expect(run.calls).toEqual([]);
    await post(
      gateway.url,
      '{"jsonrpc":"2.0","method":"tools/call","params":{"name":"erase","arguments":{}}}',
    );
    await run.end();
    expect(names(run)).toEqual(['erase']);
    expect(run.gap()).toMatchObject({ id: 'unreadable_answer' });
  });

  it('does not wait forever', async () => {
    const gateway = await gatewayFor(await slow(), { patienceMs: 200 });
    const run = gateway.openCase();
    void post(gateway.url, call('look', { ms: 60_000 })).catch(() => undefined);
    await sleep(50);
    await run.end();
    expect(run.gap()).toMatchObject({ id: 'unanswered_call' });
    expect(run.gap()!.reason).toContain('look');
    expect(gateway.pending).toBe(1);
  });

  it('is the case before, when it comes just after', async () => {
    const gateway = await gatewayFor(await slow());
    const first = gateway.openCase();
    await post(gateway.url, call('look'));
    const ending = first.end();
    await post(gateway.url, call('look_again', { ms: 100 }));
    await ending;
    expect(names(first)).toEqual(['look']);
    expect(first.gap()).toMatchObject({ id: 'late_call' });
    expect(first.gap()!.reason).toContain('look_again');
    const second = gateway.openCase();
    await second.end();
    expect(second.calls).toEqual([]);
    expect(second.gap()).toBeUndefined();
  });

  it('is the case before, when it comes long after but before the next', async () => {
    const gateway = await gatewayFor(await slow());
    const first = gateway.openCase();
    await first.end();
    expect(first.gap()).toBeUndefined();
    expect(gateway.strays).toBe(0);
    await post(gateway.url, call('look'));
    expect(first.gap()).toMatchObject({ id: 'late_call' });
    expect(gateway.strays).toBe(1);
    const second = gateway.openCase();
    await second.end();
    expect(second.calls).toEqual([]);
  });

  it('is nobody’s before the first case, and cases do not overlap', async () => {
    const gateway = await gatewayFor(await slow());
    await post(gateway.url, call('warm_up'));
    const first = gateway.openCase();
    expect(() => gateway.openCase()).toThrow(/still open/);
    await first.end();
    expect(first.calls).toEqual([]);
    expect(first.gap()).toBeUndefined();
  });

  it('cannot be told when two cases’ connections are in use at once', async () => {
    const server = await mcpServer({ sessions: true, json: true });
    const gateway = await gatewayFor(server.url);
    const first = gateway.openCase();
    const one = await clientAt(gateway.url);
    await one.callTool({ name: 'tool_0', arguments: {} });
    await first.end();
    const second = gateway.openCase();
    const two = await clientAt(gateway.url);
    await two.callTool({ name: 'tool_0', arguments: {} });
    expect(second.gap()).toBeUndefined();
    await one.callTool({ name: 'tool_1', arguments: {} });
    await second.end();
    expect(first.gap()).toMatchObject({ id: 'shared_connection' });
    expect(second.gap()).toMatchObject({ id: 'shared_connection' });
  });

  it('is plain when an agent keeps one connection for every case', async () => {
    const server = await mcpServer({ sessions: true, json: true });
    const gateway = await gatewayFor(server.url);
    let agent: Client | undefined;
    const runs: GatewayCase[] = [];
    for (let i = 0; i < 3; i += 1) {
      const run = gateway.openCase();
      agent ??= await clientAt(gateway.url);
      await agent.callTool({ name: 'tool_0', arguments: {} });
      await run.end();
      runs.push(run);
    }
    expect(runs.map((run) => [names(run), run.gap()])).toEqual([
      [['tool_0'], undefined],
      [['tool_0'], undefined],
      [['tool_0'], undefined],
    ]);
  });

  it('is plain when the server has forgotten the connection and the agent makes a new one', async () => {
    const live = new Set<string>();
    const url = await serve((req, res) => {
      let body = '';
      req.on('data', (chunk) => (body += String(chunk)));
      req.on('end', () => {
        const { method } = JSON.parse(body) as { method: string };
        const session = req.headers['mcp-session-id'];
        if (method === 'initialize') {
          const made = randomUUID();
          live.add(made);
          res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': made });
          return res.end(result({}));
        }
        if (!live.has(String(session))) {
          return res.writeHead(404).end('no such session');
        }
        res.writeHead(200, { 'content-type': 'application/json' }).end(result({}));
      });
    });
    const gateway = await gatewayFor(url);
    const session = async () => {
      const made = await post(gateway.url, '{"jsonrpc":"2.0","id":0,"method":"initialize"}');
      const at = made.headers.findIndex((name) => name.toLowerCase() === 'mcp-session-id');
      return { 'mcp-session-id': made.headers[at + 1]! };
    };
    const first = gateway.openCase();
    const old = await session();
    await post(gateway.url, call('look'), old);
    await first.end();
    live.clear();
    const second = gateway.openCase();
    expect((await post(gateway.url, call('look'), old)).status).toBe(404);
    expect((await post(gateway.url, call('look'), await session())).status).toBe(200);
    await second.end();
    expect(first.gap()).toBeUndefined();
    expect(second.gap()).toBeUndefined();
  });
});

describe('the address', () => {
  it('is kept by a standing gateway, lent to a run, and taken back', async () => {
    const server = await mcpServer({ sessions: false, json: true });
    const standing = await gatewayFor(server.url, { standing: true });
    const port = Number(new URL(standing.url).port);
    const agent = await clientAt(standing.url);
    await agent.callTool({ name: 'tool_0', arguments: {} });

    const recording = new Gateway({ target: new URL(server.url), port, quietMs: 20 });
    expect(await recording.listen()).toBe(standing.url);
    const run = recording.openCase();
    await agent.callTool({ name: 'tool_1', arguments: {} });
    await run.end();
    expect(names(run)).toEqual(['tool_1']);

    // Another run cannot take it from one that is recording.
    const other = new Gateway({ target: new URL(server.url), port });
    await expect(other.listen()).rejects.toThrow(/recording another run/);
    await recording.close();
    await expect
      .poll(
        async () => (await fetch(standing.url, { method: 'DELETE' }).catch(() => null))?.status,
        {
          timeout: 5_000,
        },
      )
      .toBeDefined();
    await agent.callTool({ name: 'tool_0', arguments: {} });
  }, 15_000);

  it('says so when another program has the port', async () => {
    const url = await serve((_req, res) => res.writeHead(404).end());
    const gateway = new Gateway({ target: new URL(url), port: Number(new URL(url).port) });
    await expect(gateway.listen()).rejects.toThrow(/taken by another program/);
  });
});

describe('an event stream', () => {
  const read = (chunks: string[]) => {
    const seen: string[] = [];
    const stream = new EventStream((data) => seen.push(data));
    for (const chunk of chunks) stream.write(chunk);
    stream.end();
    return seen;
  };
  const text =
    'id: 1\r\ndata: {"a":\r\ndata:1}\r\n\r\n: ping\r\n\r\nretry: 5\rdata: two\r\rdata: last';

  it('reads the same however it was cut up', () => {
    const whole = ['{"a":\n1}', 'two', 'last'];
    expect(read([text])).toEqual(whole);
    expect(read([...text])).toEqual(whole);
    for (let cut = 1; cut < text.length; cut += 1) {
      expect(read([text.slice(0, cut), text.slice(cut)])).toEqual(whole);
    }
  });
});
