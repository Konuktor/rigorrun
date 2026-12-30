/**
 * What a failed `rigorrun/agent/2` probe tells the person who typed the URL.
 *
 * The usual cause is not a broken agent but one that was never written for
 * this protocol. It has a way in — the black box, with a body template — and
 * this is the only place they would hear of it.
 */
import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import { probeAgent } from '../src/index.ts';

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

async function answering(status: number, type: string, body: string): Promise<string> {
  const server = createServer((request, response) => {
    request
      .resume()
      .on('end', () => response.writeHead(status, { 'content-type': type }).end(body));
  });
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return `http://127.0.0.1:${(server.address() as { port: number }).port}/chat`;
}

describe('probing an endpoint that was not written for RigorRun', () => {
  it.each([
    ['refuses the request', 422, 'application/json', '{"detail":"message is required"}'],
    ['answers in its own JSON', 200, 'application/json', '{"reply":{"text":"Hello!"}}'],
    ['answers in prose', 200, 'text/plain', 'Hello!'],
  ])('names the way to connect one that %s', async (_what, status, type, body) => {
    const probe = await probeAgent({ endpoint: await answering(status, type, body) });
    expect(probe.ok).toBe(false);
    const problem = probe.ok ? '' : probe.problem;
    expect(problem).toContain('{"ok":true}');
    expect(problem).toContain('agent add --project <id> --black-box <url>');
    expect(problem).toContain('--body-template <file>');
    expect(problem).toContain('--claim-path <path>');
  });

  it('still says an endpoint that is not there could not be reached', async () => {
    const probe = await probeAgent({ endpoint: 'http://127.0.0.1:9/' });
    expect(probe.ok ? '' : probe.problem).toMatch(/^Could not reach the endpoint/);
  });
});
