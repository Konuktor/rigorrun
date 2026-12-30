/**
 * Stopping the runner while a browser is still connected to it.
 *
 * Node's `close()` ends the connections that are idle at that moment and waits
 * for the rest. A browser always has some of the rest: a spare connection it
 * opened and never used, or one whose last request was still being answered.
 * The first held Ctrl+C for as long as the browser kept it, the second for six
 * seconds.
 */
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProxyServer } from '@rigorrun/proxy';
import { ProjectStore, Runner, Service } from '../src/index.ts';

let home: string;
let proxy: ProxyServer;
let runner: Runner;
let client: Socket;
let received: string;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), 'rigorrun-stop-'));
  proxy = new ProxyServer();
  await proxy.start();
  runner = new Runner({ service: new Service({ store: new ProjectStore(home), proxy }) });
  const port = await runner.start();
  received = '';
  // Never closes its own side, as a browser with the page still open does not.
  client = connect({ port, host: '127.0.0.1', allowHalfOpen: true });
  client.on('data', (chunk) => {
    received += String(chunk);
  });
  await new Promise<void>((resolve) => client.once('connect', () => resolve()));
});

afterEach(async () => {
  client.destroy();
  await proxy.stop();
  await rm(home, { recursive: true, force: true });
});

/** Resolves once the runner has sent this much, whenever that is. */
async function sent(text: string): Promise<void> {
  while (!received.includes(text)) {
    await new Promise<void>((resolve) => client.once('data', () => resolve()));
  }
}

// Both limits are under the six seconds Node itself would take, and far over
// the few milliseconds stopping takes.
it('does not wait for a connection that was never used', async () => {
  // Answered on a later connection, so the runner has accepted the unused one.
  expect((await fetch(`http://127.0.0.1:${runner.port}/api/runner`)).status).toBe(200);
  await runner.stop();
  expect(received).toBe('');
}, 4_000);

it('finishes the request it is answering, then does not wait for the connection', async () => {
  const body = JSON.stringify({ name: 'Asked before the stop', goal: 'g' });
  client.write(
    `POST /api/projects HTTP/1.1\r\nHost: 127.0.0.1\r\n` +
      `Authorization: Bearer ${runner.pairing.token}\r\nContent-Type: application/json\r\n` +
      `Content-Length: ${body.length}\r\nExpect: 100-continue\r\n\r\n`,
  );
  // The runner has the request and is waiting for its body.
  await sent('100 Continue');
  const stopped = runner.stop();
  client.write(body);
  await stopped;
  await sent('Asked before the stop');
  expect(received).toContain('HTTP/1.1 201');
  expect((await new ProjectStore(home).list()).map((project) => project.name)).toEqual([
    'Asked before the stop',
  ]);
}, 4_000);
