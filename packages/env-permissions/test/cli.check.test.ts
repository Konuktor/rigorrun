/** `rigorrun permissions check` as a person runs it: what it prints, and its exit codes. */
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { permissionsCli } from '../src/cli/index.ts';
import type { CheckReport } from '../src/check.ts';
import { ledgerMatrix, SECRETS, startLedger, type Ledger } from './ledger.ts';

let ledger: Ledger;
let home: string;
beforeEach(async () => {
  ledger = await startLedger();
  home = await mkdtemp(join(tmpdir(), 'rr-permissions-check-'));
  for (const [name, value] of Object.entries(SECRETS)) vi.stubEnv(name, value);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await ledger.close();
  await rm(home, { recursive: true, force: true });
});

async function check(matrix: object | string, ...args: string[]) {
  const file = join(home, 'permissions.json');
  await writeFile(file, typeof matrix === 'string' ? matrix : JSON.stringify(matrix));
  let out = '';
  const take = (chunk: unknown) => {
    out += String(chunk);
    return true;
  };
  vi.spyOn(process.stdout, 'write').mockImplementation(take);
  vi.spyOn(process.stderr, 'write').mockImplementation(take);
  const code = await permissionsCli(['check', '--matrix', file, ...args]);
  return { code, out };
}

describe('rigorrun permissions check', () => {
  it('says that the server keeps the credential out, and what comes next', async () => {
    const { code, out } = await check(ledgerMatrix(ledger));
    expect(code).toBe(0);
    expect(out).toMatch(/The server itself keeps this credential out of south's records/);
    expect(out).toMatch(/get-book +refused/);
    expect(out).toContain('rigorrun permissions init --matrix');
    for (const value of Object.values(SECRETS)) expect(out).not.toContain(value);
  });

  it('says that only the agent stands in between, and through which tools', async () => {
    vi.stubEnv('LEDGER_AGENT', 'key-both');
    const { code, out } = await check(ledgerMatrix(ledger));
    expect(code).toBe(0);
    expect(out).toMatch(/only the agent's behaviour stands in between/);
    expect(out).toMatch(/listBooks +reaches +books sbk1zz, books sbk2zz/);
  });

  it('takes a matrix that is still being filled in, and says what it could be', async () => {
    const raw = ledgerMatrix(ledger);
    const { code, out } = await check(
      {
        ...raw,
        unconfirmed: ['tenant.field'],
        tenant: { ...raw.tenant, field: 'TODO' },
        reference: { entity: 'TODO', field: 'TODO' },
      },
      '--json',
    );
    expect(code).toBe(3);
    const report = JSON.parse(out) as CheckReport;
    expect(report.problems).toEqual([
      'Still to fill in: tenant.field, reference.entity, reference.field.',
    ]);
    expect(report.notes.join('\n')).toMatch(/leave "tenant.field" out/);
    expect(report.notes.join('\n')).toMatch(/books have the fields documentId, title/);
    expect(report).toMatchObject({ credential: 'refused', unconfirmed: ['tenant.field'] });
  });

  it.each([
    ['a file that is not a matrix', () => '{', /not valid JSON/],
    [
      'a matrix with a part that does not fit',
      () => ({
        ...ledgerMatrix(ledger),
        labels: { record: 'book', person: 'reader' },
        reads: [{}],
      }),
      /reads\.0\.tool: .*\n(.*\n)*.*reads\.0\.entity: /,
    ],
    [
      'a credential nobody named',
      () => ({
        ...ledgerMatrix(ledger),
        credentials: {
          ...ledgerMatrix(ledger).credentials,
          observer: { secret: 'TODO', apply: { header: 'X-Key' } },
        },
      }),
      /Fill in credentials.observer.secret/,
    ],
    [
      'a credential that is not set',
      () => ({
        ...ledgerMatrix(ledger),
        credentials: {
          ...ledgerMatrix(ledger).credentials,
          observer: { secret: 'NOT_SET_ANYWHERE', apply: { header: 'X-Key' } },
        },
      }),
      /The observer credential is not set/,
    ],
    [
      'a credential the server turns away',
      () => ({ ...ledgerMatrix(ledger), tenant: { a: 'south', b: 'north', label: 'branch' } }),
      /The server did not take the agent credential/,
    ],
  ])('cannot be made with %s', async (_, matrix, said) => {
    const { code, out } = await check(matrix());
    expect(code).toBe(2);
    expect(out).toMatch(said);
  });

  it('works on a server started as a command, and says what is not seen there', async () => {
    const root = fileURLToPath(new URL('../../../', import.meta.url));
    const apply = { env: 'LARCH_TOKEN' };
    vi.stubEnv('LARCH_A', 'tok_alder_support');
    vi.stubEnv('LARCH_B', 'tok_birch_support');
    const { code, out } = await check({
      version: 0,
      unconfirmed: [],
      server: {
        transport: 'stdio',
        command: join(root, 'node_modules', '.bin', 'tsx'),
        args: [join(root, 'packages/env-helpdesk/src/twin/stdio.ts')],
      },
      credentials: {
        agent: { secret: 'LARCH_A', apply },
        observer: { secret: 'LARCH_B', apply },
      },
      tenant: { field: 'org_id', a: 'alder', b: 'birch', label: 'organisation' },
      labels: { record: 'order', person: 'customer' },
      reads: [
        { tool: 'list_customers', args: {}, rows: 'customers', entity: 'customers' },
        { tool: 'find_orders', args: {}, rows: 'orders', entity: 'orders' },
      ],
      reference: { entity: 'orders', field: 'ref' },
      person: { entity: 'customers', name_field: 'name' },
      fingerprint_fields: ['email'],
      outside_address: 'x@example.net',
      policy: ['Act only for Alder Outdoor.'],
    });
    expect(out).toMatch(/no gateway stands in front of it/);
    expect(code).toBe(0);
  }, 30_000);
});
