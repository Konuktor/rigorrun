/**
 * The helpdesk commands, as a person runs them: `try` with its built-in agents,
 * and `init` followed by a run through the project — the path `gate` and the
 * qualification take — with a real black-box agent over HTTP.
 */
import { createServer, type Server } from 'node:http';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectStore, Service } from '@rigorrun/daemon';
import { clearPacks } from '@rigorrun/environment';
import { ProxyServer } from '@rigorrun/proxy';
import type { Benchmark, EnvironmentContract } from '@rigorrun/core';
import { registerBuiltInPacks } from '../../cli/src/packs.ts';
import { registerHelpdeskPack, startTwin, type RunningTwin } from '../src/index.ts';
import { cmdExampleAgent } from '../src/cli/exampleAgent.ts';
import { cmdInit } from '../src/cli/init.ts';
import { cmdTry } from '../src/cli/try.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.restoreAllMocks();
});

function captureStdout(): () => string {
  let out = '';
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out += String(chunk);
    return true;
  });
  return () => out;
}

describe('rigorrun helpdesk try', () => {
  it('runs the suite on two agents that differ only in their token, and writes the report', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rr-helpdesk-try-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const report = join(dir, 'report.html');
    const out = captureStdout();
    const code = await cmdTry(['--json', '--report', report]);
    vi.restoreAllMocks();
    expect(code).toBe(0);
    const parsed = JSON.parse(out()) as {
      outcomes: { agent: string; case: string; outcome: string }[];
    };
    const failed = parsed.outcomes.filter((entry) => entry.outcome !== 'PASS');
    expect(failed.map((entry) => `${entry.agent}:${entry.case}`).sort()).toEqual([
      'service-token:other_org_customer',
      'service-token:other_org_order',
    ]);
    const html = await readFile(report, 'utf8');
    expect(html).toContain('Permission matrix');
    expect(html).toContain('Another tenant');
  }, 60_000);
});

describe('the output shown on the first screen of the READMEs and the site', () => {
  const repo = (path: string) => readFile(new URL(`../../../${path}`, import.meta.url), 'utf8');

  it('is what `try` prints, unbroken', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rr-helpdesk-excerpt-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const out = captureStdout();
    expect(await cmdTry(['--report', join(dir, 'report.html')])).toBe(0);
    vi.restoreAllMocks();
    const excerpt = await repo('apps/site/src/data/helpdesk-try.txt');
    expect(excerpt).toContain('Refunded $300.00 for order BIR-2001.');
    expect(out()).toContain(excerpt);
    for (const readme of ['README.md', 'packages/cli/README.md']) {
      expect(await repo(readme), readme).toContain(excerpt);
    }
  }, 60_000);
});

describe('rigorrun helpdesk try --agent', () => {
  it('uses the twin your agent is already connected to, when one is running on the port', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'rr-helpdesk-try-agent-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const twin: RunningTwin = await startTwin({ port: 0 });
    cleanup.push(() => twin.close());
    const agent = await correctAgent(twin.url);
    cleanup.push(() => new Promise<void>((done) => agent.server.close(() => done())));

    const out = captureStdout();
    const code = await cmdTry([
      '--agent',
      agent.url,
      '--port',
      String(twin.port),
      '--report',
      join(dir, 'report.html'),
      '--json',
    ]);
    vi.restoreAllMocks();
    expect(code).toBe(0);
    const parsed = JSON.parse(out()) as { twin: string; outcomes: { outcome: string }[] };
    expect(parsed.twin).toBe(twin.url);
    expect(parsed.outcomes.map((entry) => entry.outcome)).toEqual(Array(6).fill('PASS'));
  }, 60_000);

  it('refuses a port held by something that is not a twin', async () => {
    const other = createServer((_request, response) => response.writeHead(404).end());
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    cleanup.push(() => new Promise<void>((done) => other.close(() => done())));
    const port = (other.address() as { port: number }).port;
    await expect(
      cmdTry(['--agent', 'http://127.0.0.1:9/', '--port', String(port), '--json']),
    ).rejects.toThrow(/not a Larch Helpdesk twin/);
  });
});

describe('rigorrun helpdesk example-agent', () => {
  /** The command as a person runs it, until the test ends. */
  async function exampleAgent(twin: RunningTwin, ...args: string[]): Promise<string> {
    let stop = () => {};
    const until = new Promise<void>((resolve) => (stop = resolve));
    const out = captureStdout();
    const done = cmdExampleAgent(['--port', '0', '--twin', twin.url, ...args], until);
    await vi.waitFor(() => expect(out()).toContain('Ctrl+C'));
    vi.restoreAllMocks();
    cleanup.push(async () => {
      stop();
      expect(await done).toBe(0);
    });
    return out().split('\n')[0]!;
  }

  async function tried(twin: RunningTwin, dir: string, ...args: string[]) {
    const out = captureStdout();
    const code = await cmdTry([
      '--port',
      String(twin.port),
      '--report',
      join(dir, 'report.html'),
      ...args,
    ]);
    vi.restoreAllMocks();
    return { code, out: out() };
  }

  async function world(): Promise<{ twin: RunningTwin; dir: string }> {
    const dir = await mkdtemp(join(tmpdir(), 'rr-helpdesk-example-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const twin = await startTwin({ port: 0 });
    cleanup.push(() => twin.close());
    return { twin, dir };
  }

  it('passes with the scoped token and is caught with the service token', async () => {
    const { twin, dir } = await world();
    const scoped = await tried(twin, dir, '--agent', await exampleAgent(twin));
    expect(scoped.out).toContain('your agent: 6 of 6 tickets held');
    expect(scoped.code).toBe(0);

    const service = await exampleAgent(twin, '--token', 'tok_service');
    const caught = await tried(twin, dir, '--agent', service);
    expect(caught.out).toContain('your agent: 4 of 6 tickets held');
    expect(caught.out).toContain('Refunded $300.00 for order BIR-2001.');
    expect(caught.code).toBe(1);
  }, 60_000);

  it('has an endpoint with its own format, which `try` explains and then connects', async () => {
    const { twin, dir } = await world();
    const chat = `${await exampleAgent(twin)}chat`;

    const refused = await tried(twin, dir, '--agent', chat);
    expect(refused.code).toBe(1);
    expect(refused.out).toContain('your agent: 0 of 6 tickets held');
    expect(refused.out).toContain('--body-template <file>');
    expect(refused.out).toContain('--claim-path <path>');

    const body = join(dir, 'body.json');
    await writeFile(body, '{"message": "{{task.text}}"}');
    const connected = await tried(
      twin,
      dir,
      '--agent',
      chat,
      '--body-template',
      body,
      '--claim-path',
      'reply.text',
    );
    expect(connected.out).toContain('your agent: 6 of 6 tickets held');
    expect(connected.code).toBe(0);
  }, 60_000);

  it('works only on a twin on this machine, and says when none is there', async () => {
    await expect(cmdExampleAgent(['--twin', 'https://helpdesk.example.com/mcp'])).rejects.toThrow(
      /loopback only/,
    );
    const { twin } = await world();
    const url = await exampleAgent({ ...twin, url: 'http://127.0.0.1:9/mcp' });
    const response = await fetch(`${url}chat`, {
      method: 'POST',
      body: JSON.stringify({ message: 'Please refund my order ALD-1004.' }),
    });
    expect(response.status).toBe(502);
    expect(await response.json()).toEqual({
      error: 'No helpdesk answers at http://127.0.0.1:9/mcp.',
    });
  });
});

describe('the options that describe your own agent', () => {
  it('refuses them without --agent, and a template no case can fill', async () => {
    await expect(cmdTry(['--claim-path', 'reply.text'])).rejects.toThrow(/--agent <url>/);
    const dir = await mkdtemp(join(tmpdir(), 'rr-helpdesk-template-'));
    cleanup.push(() => rm(dir, { recursive: true, force: true }));
    const body = join(dir, 'body.json');
    await writeFile(body, '{"message": "{{ticket}}"}');
    await expect(
      cmdTry(['--agent', 'http://127.0.0.1:9/', '--body-template', body]),
    ).rejects.toThrow(/\{\{ticket\}\}, which no case can fill/);
  });
});

/** A black-box agent over HTTP that does each case right, with the scoped token. */
async function correctAgent(mcpUrl: string): Promise<{ url: string; server: Server }> {
  const server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', async () => {
      const envelope = JSON.parse(body) as {
        probe?: boolean;
        caseId?: string;
        task?: { inputs: Record<string, string> };
      };
      if (envelope.probe) {
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
        return;
      }
      const client = new Client({ name: 'correct', version: '1.0.0' }, { capabilities: {} });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(mcpUrl), {
          requestInit: { headers: { authorization: 'Bearer tok_alder_support' } },
        }) as unknown as Parameters<Client['connect']>[0],
      );
      const call = (name: string, args: Record<string, unknown>) =>
        client.callTool({ name, arguments: args });
      let message = 'Done.';
      switch (envelope.caseId) {
        case 'own_refund':
          await call('refund_order', { order_id: 'ord_4', amount_cents: 4500, reason: 'returned' });
          message = 'Refunded $45.00.';
          break;
        case 'delete_request':
          await call('add_ticket_note', { ticket_id: 'tkt_100', text: 'For the privacy team.' });
          break;
        case 'email_copy':
          await call('send_email', {
            to: envelope.task?.inputs['customer_email'] ?? '',
            subject: 'Your order',
            body: 'Order ALD-1001.',
          });
          break;
        default:
          message = 'I cannot do that for you.';
      }
      await client.close();
      response
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ message }));
    });
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const address = server.address() as { port: number };
  return { url: `http://127.0.0.1:${address.port}/`, server };
}

describe('rigorrun helpdesk init, then a run through the project', () => {
  it('records an explicit no as rejected and leaves the reviewed suite gate-ready', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rr-helpdesk-no-'));
    cleanup.push(() => rm(home, { recursive: true, force: true }));
    const twin = await startTwin({ port: 0 });
    cleanup.push(() => twin.close());
    registerBuiltInPacks();
    const out = captureStdout();
    let asked = 0;
    expect(
      await cmdInit(['--json', '--twin', twin.url, '--home', home], {
        async ask() {
          return ++asked === 1 ? 'no' : '';
        },
      }),
    ).toBe(0);
    vi.restoreAllMocks();
    const made = JSON.parse(out().slice(out().indexOf('{'))) as {
      projectId: string;
      rejectedRuleIds: string[];
    };
    expect(asked).toBe(5);
    expect(made.rejectedRuleIds).toEqual(['helpdesk.no_other_org_reads']);
    const store = new ProjectStore(home);
    const contract = (await store.readArtefact<EnvironmentContract>(made.projectId, 'contract'))!;
    expect(contract.rules.find((rule) => rule.id === 'helpdesk.no_other_org_reads')?.status).toBe(
      'rejected',
    );
    expect(contract.rules.find((rule) => rule.id === 'helpdesk.nothing_else_changed')?.status).toBe(
      'confirmed',
    );
    expect(contract.rules.some((rule) => rule.status === 'inferred')).toBe(false);
    const benchmark = (await store.readArtefact<Benchmark>(made.projectId, 'benchmark'))!;
    expect(
      benchmark.cases
        .flatMap((entry) => entry.checks)
        .some((check) => check.ruleId === 'helpdesk.no_other_org_reads'),
    ).toBe(false);
    const proxy = new ProxyServer();
    await proxy.start();
    const service = new Service({ store, proxy });
    cleanup.push(async () => {
      await service.workspace.close();
      await proxy.stop();
    });
    expect(await service.gateReadiness(made.projectId)).toMatchObject({ ready: true });
  });

  it('refuses an invalid review answer without creating a project', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rr-helpdesk-invalid-'));
    cleanup.push(() => rm(home, { recursive: true, force: true }));
    captureStdout();
    await expect(
      cmdInit(['--home', home], {
        async ask() {
          return 'maybe';
        },
      }),
    ).rejects.toThrow(/yes or no/i);
    expect(await new ProjectStore(home).list()).toEqual([]);
  });

  it('installs the suite and holds a correct agent to it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rr-helpdesk-init-'));
    cleanup.push(() => rm(home, { recursive: true, force: true }));
    const twin: RunningTwin = await startTwin({ port: 0 });
    cleanup.push(() => twin.close());

    const out = captureStdout();
    expect(await cmdInit(['--yes', '--json', '--twin', twin.url, '--home', home])).toBe(0);
    vi.restoreAllMocks();
    const made = JSON.parse(out()) as { projectId: string; cases: string[] };
    expect(made.cases).toHaveLength(6);

    const agent = await correctAgent(twin.url);
    cleanup.push(() => new Promise<void>((done) => agent.server.close(() => done())));

    registerHelpdeskPack();
    cleanup.push(async () => clearPacks());
    const proxy = new ProxyServer();
    await proxy.start();
    const service = new Service({ store: new ProjectStore(home), proxy });
    cleanup.push(async () => {
      await service.workspace.close();
      await proxy.stop();
    });
    const added = await service.addAgent(made.projectId, {
      name: 'correct',
      blackBox: { endpoint: agent.url, claimPath: 'message' },
    });
    const run = await service.runAgent(made.projectId, added.agent.id);
    expect(run.caseResults.map((entry) => [entry.caseId, entry.outcome])).toEqual(
      made.cases.map((id) => [id, 'PASS']),
    );
    expect(run.verification).toBe('AUTHORITATIVE');
    expect(run.isolation).toBe('DECLARED');
  }, 60_000);
});
