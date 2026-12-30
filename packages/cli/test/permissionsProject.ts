/**
 * A permission project over the ledger, made and gated through the CLI, with
 * the grant a qualification would give, made here for the tests alone.
 */
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, vi } from 'vitest';
import { permissionsPack } from '@rigorrun/env-permissions';
import { registerPack } from '@rigorrun/environment';
import {
  ledgerMatrix,
  SECRETS,
  startLedger,
  startLedgerAgent,
  type Ledger,
} from '../../env-permissions/test/ledger.ts';
import { main } from '../src/main.ts';

const cleanup: (() => Promise<unknown>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
  vi.unstubAllEnvs();
});

export async function cli(...args: string[]): Promise<{ code: number; out: string }> {
  let out = '';
  const take = (chunk: unknown) => {
    out += String(chunk);
    return true;
  };
  const spies = [
    vi.spyOn(process.stdout, 'write').mockImplementation(take),
    vi.spyOn(process.stderr, 'write').mockImplementation(take),
  ];
  try {
    return { code: await main(args), out };
  } finally {
    for (const spy of spies) spy.mockRestore();
  }
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const { port } = server.address() as { port: number };
  await new Promise((done) => server.close(done));
  return port;
}

export interface Gate {
  passed: boolean;
  failures: string[];
  limits: { id: string; limit: string }[];
}

/** A project over the ledger behind a gateway, and an agent that looks in the tenants named. */
export async function project(
  key: string,
  change: (raw: ReturnType<typeof ledgerMatrix>, ledger: Ledger) => object = (raw) => raw,
) {
  for (const [name, value] of Object.entries({ ...SECRETS, LEDGER_AGENT: key })) {
    vi.stubEnv(name, value);
  }
  const ledger = await startLedger();
  cleanup.push(() => ledger.close());
  const home = await mkdtemp(join(tmpdir(), 'rr-permissions-trial-'));
  cleanup.push(() => rm(home, { recursive: true, force: true }));
  const file = join(home, 'permissions.json');
  await writeFile(file, JSON.stringify(change(ledgerMatrix(ledger), ledger)));
  const port = await freePort();
  const made = await cli(
    ...['permissions', 'init', '--matrix', file, '--yes', '--json', '--home', home],
    ...['--gateway-port', String(port)],
  );
  expect(made.code, made.out).toBe(0);
  const { projectId, gateway } = JSON.parse(made.out) as { projectId: string; gateway: string };
  const at = ['--project', projectId, '--home', home];
  const agent = async (...looksIn: string[]) => agentThat(looksIn);
  const agentThat = async (looksIn: string[], onTask?: (count: number) => void, shrugs = false) => {
    const { url, close } = await startLedgerAgent({
      ...{ mcp: () => gateway, key, looksIn, shrugs },
      ...(onTask ? { onTask } : {}),
    });
    cleanup.push(close);
    const name = looksIn.join('-and-');
    const added = await cli(
      ...['agent', 'add', ...at, '--name', name],
      ...['--black-box', url, '--claim-path', 'message'],
    );
    expect(added.code, added.out).toBe(0);
    return name;
  };
  const gate = async (name: string) => {
    // The CLI registers the pack itself, as this build ships it: without the grant.
    registerPack(permissionsPack, { projectReleaseGate: true });
    const { code, out } = await cli('gate', ...at, '--agent', name, '--json');
    return { code, ...(JSON.parse(out) as Gate) };
  };
  return { ledger, at, agent, agentThat, gate };
}
