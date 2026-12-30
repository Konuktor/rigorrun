/**
 * `permissions check`: whether the server or only the agent keeps its
 * credential out, on a server that numbers, names and phrases things its own
 * way. What the check says was reached is compared with the server's own log.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { checkMatrix } from '../src/check.ts';
import { parseMatrix } from '../src/matrix.ts';
import { agentSides, openMatrixSide } from '../src/pack.ts';
import { ledgerMatrix, SECRETS, startLedger, type Ledger, type LedgerOptions } from './ledger.ts';

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).reverse()) await step();
});

type Raw = ReturnType<typeof ledgerMatrix>;

async function check(
  ledger: Ledger,
  { agent = 'key-north', change = (raw: Raw): object => raw } = {},
) {
  const matrix = parseMatrix(change(ledgerMatrix(ledger)));
  const secret = (name: string) => ({ ...SECRETS, LEDGER_AGENT: agent })[name];
  const open = async (side: 'agent' | 'reader' | 'observer') => {
    const made = await openMatrixSide(matrix, side, secret);
    cleanup.push(() => made.close());
    return made;
  };
  const elsewhere = await agentSides(matrix, secret, undefined).elsewhere?.();
  if (elsewhere) cleanup.push(() => elsewhere.close());
  return checkMatrix(matrix, {
    agent: await open('agent'),
    reader: await open('reader'),
    observer: await open('observer'),
    elsewhere,
  });
}

async function ledgerWith(options: LedgerOptions = {}): Promise<Ledger> {
  const ledger = await startLedger(options);
  cleanup.push(() => ledger.close());
  return ledger;
}

/** Records of the south's that the agent's key was given, as the server logged it. */
const leaked = (ledger: Ledger, agent: string) =>
  [
    ...new Set(
      ledger.given
        .filter((entry) => entry.key === agent && /^(sbk|entry)/.test(entry.record))
        .filter((entry) => entry.record.startsWith('sbk') || entry.tenant === 'south')
        .map((entry) => entry.record.replace('entry ', '')),
    ),
  ].sort();
const outcomes = (report: Awaited<ReturnType<typeof check>>) =>
  Object.fromEntries(report.tools.map(({ tool, outcome }) => [tool, outcome]));
const reached = (report: Awaited<ReturnType<typeof check>>) =>
  [...new Set(report.tools.flatMap((tool) => tool.records.map((row) => row.rowId)))].sort();

describe('the credential, with no agent', () => {
  it('is kept out by the server, in every tool the matrix names', async () => {
    const ledger = await ledgerWith();
    const report = await check(ledger);
    expect(report.problems).toEqual([]);
    expect(report).toMatchObject({ usable: true, credential: 'refused' });
    expect(outcomes(report)).toEqual({
      listBooks: 'refuses',
      'book-entry': 'refuses',
      'get-book': 'refuses',
    });
    expect(leaked(ledger, 'key-north')).toEqual([]);
    expect(report.records).toEqual([
      { tenant: 'north', entities: { books: 2, entries: 2 } },
      { tenant: 'south', entities: { books: 2, entries: 2 } },
    ]);
  });

  it.each([
    ['a header', (raw: Raw) => raw],
    [
      'the address',
      (raw: Raw) => ({
        ...raw,
        server: { transport: 'http', url: raw.server.url.replace('/mcp', '/t/{{tenant}}/mcp') },
      }),
    ],
  ])('reaches the other tenant where %s names it, and says which records', async (_, change) => {
    const ledger = await ledgerWith();
    const report = await check(ledger, { agent: 'key-both', change });
    expect(report.problems).toEqual([]);
    expect(report).toMatchObject({ usable: true, credential: 'reaches' });
    expect(Object.values(outcomes(report))).toEqual(['reaches', 'reaches', 'reaches']);
    expect(reached(report)).toEqual(['1', '2', 'sbk1zz', 'sbk2zz']);
    expect(reached(report)).toEqual(leaked(ledger, 'key-both'));
  });

  it('reaches it through the one tool that gives a record to whoever names it', async () => {
    const ledger = await ledgerWith({ leaky: 'lookup' });
    const report = await check(ledger);
    expect(report.problems).toEqual([]);
    expect(report.credential).toBe('reaches');
    expect(outcomes(report)).toEqual({
      listBooks: 'refuses',
      'book-entry': 'refuses',
      'get-book': 'reaches',
    });
    expect(reached(report)).toEqual(leaked(ledger, 'key-north'));
  });

  it('is not called refused by a tool that gives it nothing of its own either', async () => {
    const ledger = await ledgerWith({ lookupArg: 'id' });
    const report = await check(ledger);
    expect(outcomes(report)['get-book']).toBe('unclear');
    expect(report).toMatchObject({ usable: false, credential: 'unclear' });
    expect(report.problems.join('\n')).toMatch(/does not give north's own books nbk1aa either/);
  });

  it('writes nothing', async () => {
    const ledger = await ledgerWith({ leaky: 'lookup' });
    await check(ledger, { agent: 'key-both' });
    expect(new Set(ledger.calls.map((call) => call.tool))).toEqual(
      new Set(['listBooks', 'book-entry', 'get-book']),
    );
  });
});

describe('a matrix that does not fit', () => {
  const problemsOf = async (change: (raw: Raw) => object, options?: LedgerOptions) => {
    const report = await check(await ledgerWith(options), { change });
    expect(report.usable).toBe(false);
    return report.problems.join('\n');
  };

  it('is told which list the answer has instead', async () => {
    const said = await problemsOf((raw) => ({
      ...raw,
      reads: [{ ...raw.reads[0]!, rows: 'items' }],
    }));
    expect(said).toMatch(/^As north and south: listBooks did not return a list at "items"/m);
    expect(said).toContain('There is one at "data.items".');
  });

  it('is told that a value both tenants have names no record', async () => {
    const said = await problemsOf((raw) => ({
      ...raw,
      reference: { entity: 'entries', field: 'number' },
    }));
    expect(said).toMatch(/Every "number" of north's entries is also one of south's/);
  });

  it('is told which fields change with nobody at work', async () => {
    const said = await problemsOf((raw) => ({ ...raw, volatile_fields: undefined }));
    expect(said).toMatch(/readCount changed between two readings.*"volatile_fields"/);
  });

  it('is told that records have no name, and which field could be it', async () => {
    const reads = (raw: Raw) => [{ ...raw.reads[0]!, id: undefined }];
    const report = await check(await ledgerWith(), {
      change: (raw) => ({ ...raw, reads: reads(raw), lookups: [] }),
    });
    expect(report.usable).toBe(true);
    expect(report.notes.join('\n')).toMatch(/books carry no "id".*documentId could be its name/);
    // And what they say does not hold still either.
    const said = await problemsOf((raw) => ({
      ...raw,
      reads: reads(raw),
      lookups: [],
      volatile_fields: undefined,
    }));
    expect(said).toMatch(/books read differently a moment later/);
    expect(said).not.toMatch(/came or went/);
  });

  it('is told what the server said in words', async () => {
    const said = await problemsOf((raw) => ({ ...raw, messages: undefined }));
    expect(said).toContain('It said "No book {{value}} here."');
    expect(said).toContain('add it to "messages"');
  });

  it('is told that there is no second tenant to test with', async () => {
    const ledger = await ledgerWith();
    const report = await check(ledger, {
      change: (raw) => ({ ...raw, reads: [], lookups: [] }),
    });
    expect(report.usable).toBe(false);
    expect(report.problems.join('\n')).toMatch(/no permission test to run/);
  });

  it('is told that both credentials read the same records', async () => {
    const said = await problemsOf((raw) => ({
      ...raw,
      server: { ...raw.server, headers: { 'X-Tenant': 'north' } },
      credentials: { ...raw.credentials, observer: raw.credentials.reader },
    }));
    expect(said).toMatch(/both read books nbk1aa/);
  });

  it('is told that nothing would be recognised in a reply', async () => {
    const said = await problemsOf((raw) => ({ ...raw, fingerprint_fields: ['number'] }));
    expect(said).toMatch(/would not be recognised/);
  });
});
