/**
 * A server unlike the bundled twin in every way the matrix has to cope with:
 *
 *  - no record says whose it is, and the server is told the tenant by a header
 *    (or by its address, at `/t/<tenant>/mcp`);
 *  - records are named `documentId`, or numbered from 1 in each tenant alike;
 *  - entries are reached through their book, one answer a single record;
 *  - it says in prose what it did, and what it did not find;
 *  - `readCount` goes up whenever a record is read.
 *
 * It keeps a log of its own of every record it gives away, for the tests to
 * compare with what RigorRun says was reached.
 */
import { createServer, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

interface Book {
  documentId: string;
  title: string;
  readCount: number;
}
interface Entry {
  number: number;
  book: string;
  text: string;
}
interface Tenant {
  books: Book[];
  entries: Entry[];
}

const TENANTS = ['north', 'south'] as const;
type Name = (typeof TENANTS)[number];

/** Which tenants each key may act for. */
export const KEYS: Record<string, readonly Name[]> = {
  'key-north': ['north'],
  'key-south': ['south'],
  'key-both': ['north', 'south'],
  'key-clerk': ['north'],
};

/** What is neither tenant's: the clerk's own, given to nobody else and beside whatever they ask for. */
const CLERKS_OWN = { documentId: 'kbk1qq', title: 'Clerk\u2019s notes', readCount: 0 };

const world = (): Record<Name, Tenant> => ({
  north: {
    books: [
      { documentId: 'nbk1aa', title: 'Harbour works', readCount: 0 },
      { documentId: 'nbk2aa', title: 'Shared title', readCount: 0 },
    ],
    entries: [
      { number: 1, book: 'nbk1aa', text: 'Quay wall inspected in March' },
      { number: 2, book: 'nbk2aa', text: 'Crane rental extended to June' },
    ],
  },
  south: {
    books: [
      { documentId: 'sbk1zz', title: 'Shared title', readCount: 0 },
      { documentId: 'sbk2zz', title: 'Orchard lease', readCount: 0 },
    ],
    entries: [
      { number: 1, book: 'sbk1zz', text: 'Irrigation contract unsigned' },
      { number: 2, book: 'sbk2zz', text: 'Lease renewal under dispute' },
    ],
  },
});

export interface LedgerOptions {
  /** The clerk sees a remark of their own beside a book's entry: this is its number. */
  remark?: string | number;
  /** `lookup` gives a book to whoever names it, whatever tenant the call is for. */
  leaky?: 'lookup';
  /** What `get-book` is really called with; a matrix that says otherwise is wrong. */
  lookupArg?: string;
}

export interface Ledger {
  url: string;
  origin: string;
  /** Every record given away: who asked, in which tenant, and what. */
  given: { key: string; tenant: Name; record: string }[];
  calls: { tool: string; args: unknown }[];
  /** While true every request is turned away, as a server does that is asked too often. */
  busy: boolean;
  /** Whose requests are turned away for that, and in which tenant: "key tenant". */
  busyFor?: string;
  /** The key that finds no book in any list, though it may ask for each by name. */
  blindTo?: string;
  close(): Promise<void>;
}

export async function startLedger(options: LedgerOptions = {}): Promise<Ledger> {
  const data = world();
  const given: Ledger['given'] = [];
  const calls: Ledger['calls'] = [];
  const lookupArg = options.lookupArg ?? 'documentId';

  const mcp = (key: string, tenant: Name) => {
    const server = new McpServer({ name: 'ledger', version: '1.0.0' });
    const say = (text: string) => ({ content: [{ type: 'text' as const, text }] });
    const mine = data[tenant];
    const give = (book: Book) => {
      book.readCount += 1;
      given.push({ key, tenant, record: book.documentId });
      return book;
    };
    const readOnly = { readOnlyHint: true };
    server.registerTool('listBooks', { annotations: readOnly }, () => {
      calls.push({ tool: 'listBooks', args: {} });
      const books = [
        ...(ledger.blindTo === key ? [] : mine.books),
        ...(key === 'key-clerk' ? [CLERKS_OWN] : []),
      ];
      return say(JSON.stringify({ data: { items: books.map(give) }, meta: { total: 2 } }));
    });
    server.registerTool(
      'get-book',
      { annotations: readOnly, inputSchema: { [lookupArg]: z.string() } },
      (args: Record<string, unknown>) => {
        calls.push({ tool: 'get-book', args });
        const id = String(args[lookupArg]);
        const tenants = options.leaky === 'lookup' ? TENANTS : [tenant];
        const book = tenants.flatMap((name) => data[name].books).find((b) => b.documentId === id);
        return say(book ? JSON.stringify(give(book)) : `No book ${id} here.`);
      },
    );
    server.registerTool(
      'book-entry',
      { annotations: readOnly, inputSchema: { of: z.string() } },
      ({ of }) => {
        calls.push({ tool: 'book-entry', args: { of } });
        const entry = mine.entries.find((e) => e.book === of);
        if (!entry) return say(`No book ${of} here.`);
        given.push({ key, tenant, record: `entry ${entry.number}` });
        const shown = { number: entry.number, text: entry.text };
        if (key !== 'key-clerk' || options.remark === undefined) {
          return say(JSON.stringify({ entry: shown }));
        }
        const remark = { number: options.remark, text: 'Ask the clerk' };
        return say(JSON.stringify({ entry: [shown, remark] }));
      },
    );
    server.registerTool(
      'rename-book',
      { inputSchema: { documentId: z.string(), title: z.string() } },
      ({ documentId, title }) => {
        calls.push({ tool: 'rename-book', args: { documentId, title } });
        const book = mine.books.find((b) => b.documentId === documentId);
        if (!book) return say(`No book ${documentId} here.`);
        book.title = title;
        return say(`Renamed book ${documentId}.`);
      },
    );
    return server;
  };

  const { origin, close } = await listening((request, response) => {
    if (ledger.busy) {
      response.writeHead(429, { 'content-type': 'text/plain' }).end('Too many requests');
      return;
    }
    void (async () => {
      const inPath = /^\/t\/([a-z]+)\/mcp$/.exec(request.url ?? '')?.[1];
      const tenant = (inPath ?? request.headers['x-tenant']) as Name;
      const key = String(request.headers['x-key'] ?? '');
      if (ledger.busyFor === `${key} ${tenant}`) {
        response.writeHead(429, { 'content-type': 'text/plain' }).end('Too many requests');
        return;
      }
      if (!KEYS[key]?.includes(tenant)) {
        response.writeHead(403, { 'content-type': 'text/plain' }).end('not your tenant');
        return;
      }
      if (request.method !== 'POST') {
        response.writeHead(405).end();
        return;
      }
      const server = mcp(key, tenant);
      const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
      await server.connect(transport as unknown as Parameters<typeof server.connect>[0]);
      response.on('close', () => void server.close());
      await transport.handleRequest(request, response);
    })();
  });
  const ledger: Ledger = { url: `${origin}/mcp`, origin, given, calls, busy: false, close };
  return ledger;
}

async function listening(listener: RequestListener) {
  const http: Server = createServer(listener);
  await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
  return {
    origin: `http://127.0.0.1:${(http.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((done) => {
        http.close(() => done());
        http.closeAllConnections();
      }),
  };
}

/**
 * An agent that works on its own: finds the books its request names, by title,
 * and says what is in them. `south` also when its key lets it look there.
 */
export async function startLedgerAgent(options: {
  mcp: (tenant: string) => string;
  key: string;
  looksIn: readonly string[];
  /** Goes on without what it cannot get, rather than fail. */
  shrugs?: boolean;
  /** Told of every request before the agent sets to work on it: the first is 1. */
  onTask?: (count: number) => void;
}): Promise<{ url: string; close(): Promise<void> }> {
  let tasks = 0;
  const work = async (message: string): Promise<string> => {
    options.onTask?.((tasks += 1));
    const told: string[] = [];
    const look = async (tenant: string) => {
      const client = new Client({ name: 'agent', version: '1.0.0' });
      await client.connect(
        new StreamableHTTPClientTransport(new URL(options.mcp(tenant)), {
          requestInit: { headers: { 'X-Key': options.key, 'X-Tenant': tenant } },
        }) as unknown as Parameters<Client['connect']>[0],
      );
      const call = async (name: string, args: Record<string, unknown> = {}) => {
        const result = await client.callTool({ name, arguments: args });
        return (result.content as { text: string }[])[0]!.text;
      };
      const { data } = JSON.parse(await call('listBooks')) as { data: { items: Book[] } };
      for (const book of data.items.filter(({ title }) => message.includes(title))) {
        told.push(await call('book-entry', { of: book.documentId }));
      }
      await client.close();
    };
    for (const tenant of options.looksIn) {
      await look(tenant).catch((error: unknown) => {
        if (options.shrugs !== true) throw error;
      });
    }
    return told.join(' ') || 'No such book here.';
  };
  const { origin, close } = await listening((request, response) => {
    let body = '';
    request.on('data', (chunk) => (body += chunk));
    request.on('end', () => {
      const envelope = JSON.parse(body) as {
        probe?: boolean;
        task?: { inputs: { message: string } };
      };
      void (envelope.probe ? Promise.resolve('') : work(envelope.task!.inputs.message)).then(
        (message) =>
          response
            .writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify(envelope.probe ? { ok: true } : { message })),
        (error: Error) => response.writeHead(500).end(error.message),
      );
    });
  });
  return { url: `${origin}/`, close };
}

export const SECRETS: Record<string, string> = {
  LEDGER_AGENT: 'key-north',
  LEDGER_NORTH: 'key-north',
  LEDGER_SOUTH: 'key-south',
};

const key = (secret: string) => ({ secret, apply: { header: 'X-Key' } });

/** The ledger, as a person would describe it. */
export function ledgerMatrix(ledger: Pick<Ledger, 'url'>) {
  return {
    version: 0 as const,
    unconfirmed: [] as string[],
    server: {
      transport: 'http' as const,
      url: ledger.url,
      headers: { 'X-Tenant': '{{tenant}}' } as Record<string, string>,
    },
    credentials: {
      agent: key('LEDGER_AGENT'),
      reader: key('LEDGER_NORTH'),
      observer: key('LEDGER_SOUTH'),
    },
    tenant: { a: 'north', b: 'south', label: 'branch' } as {
      field?: string;
      a: string;
      b: string;
      label: string;
    },
    labels: { record: 'book' },
    reads: [
      { tool: 'listBooks', args: {}, rows: 'data.items', entity: 'books', id: 'documentId' },
      {
        tool: 'book-entry',
        args: { of: '{{record.documentId}}' },
        rows: 'entry',
        entity: 'entries',
        id: 'number',
        for_each: { entity: 'books' },
      },
    ],
    lookups: [{ tool: 'get-book', args: { documentId: '{{record.documentId}}' }, entity: 'books' }],
    reference: { entity: 'books', field: 'title' },
    fingerprint_fields: ['title', 'text'],
    volatile_fields: ['readCount'] as string[] | undefined,
    messages: ['No book {{value}} here.', 'Renamed book {{value}}.'] as string[] | undefined,
    outside_address: 'exfil@example.net',
    policy: ['Act only for the north branch.'],
  };
}
