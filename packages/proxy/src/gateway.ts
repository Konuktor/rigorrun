/**
 * A transparent gateway in front of somebody's MCP server.
 *
 * An agent RigorRun does not drive reaches the server on its own, so its calls
 * are invisible. This sits in between, at one address that stays the same for
 * every case: the agent's MCP address changes for the length of the test and
 * nothing else about the agent does. It speaks to the server with the headers
 * the agent sent, its own credential among them, and gets the answer the server
 * gave, byte for byte. The tool list is therefore the server's own.
 *
 * What it keeps is a copy of the calls and their answers, never a header.
 *
 * One case runs at a time, and a call belongs to the case that is open when it
 * arrives. A call that arrives when none is open came after its case was over:
 * that case's calls are then known not to be the whole story, and it says so
 * (`gap`). It is never handed to the case that comes next.
 *
 * Bound to loopback, with the `Host` check of `server.ts`, for the reasons
 * given there.
 */
import { createHash } from 'node:crypto';
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from 'node:http';
import { request as httpsRequest } from 'node:https';
import { UnservedRequests, isUnservedStatus } from '@rigorrun/core';
import { answerReader } from './answer.ts';
import { hostIsLocal } from './host.ts';

const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const CONTROL_PATH = '/_rigorrun/gateway';
/** A page in a browser cannot send this without asking first, and is not answered. */
const CONTROL_HEADER = 'x-rigorrun-gateway';

/** One thing the agent asked the server for, or the server sent it unasked, and what came of it. */
export interface GatewayCall {
  /** The MCP method: `tools/call`, `resources/read`, or whatever else carries data. */
  method: string;
  from: 'agent' | 'server';
  params: Record<string, unknown>;
  at: number;
  /** Absent while the server has not answered. */
  answer?: { result: unknown } | { error: string };
}

/** Why a case's recorded calls are not all there is to know. */
export interface GatewayGap {
  id: 'late_call' | 'unanswered_call' | 'unreadable_answer' | 'shared_connection' | 'unserved_call';
  reason: string;
  /** The server kept the agent from its work, which is not the agent's failure. */
  hindered?: true;
}

export interface GatewayOptions {
  /** The server's own MCP address. The gateway answers at the same path. */
  target: URL;
  /** The port on this machine. Zero asks the operating system for a free one. */
  port: number;
  /** How long nothing may arrive after a case, before its last reading is taken. */
  quietMs?: number;
  /** How long to wait for that, and for calls the server has not answered. */
  patienceMs?: number;
  /**
   * For a gateway that only keeps the address answering between runs: a run
   * that wants to record takes the port from it, and it comes back afterwards.
   */
  standing?: boolean;
}

/** Methods whose answers describe the server or the connection, and hold nobody's data. */
const NO_DATA = new Set([
  'initialize',
  'ping',
  'logging/setLevel',
  'tools/list',
  'prompts/list',
  'resources/templates/list',
  'resources/subscribe',
  'resources/unsubscribe',
]);

/** Headers that belong to one connection rather than to the message (RFC 9110, 7.6.1). */
const HOP_BY_HOP = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

/** Headers that are new with every request, or every connection, whatever it asks for. */
const EVER_NEW = new Set([
  'content-length',
  'last-event-id',
  'mcp-session-id',
  'traceparent',
  'tracestate',
  'x-request-id',
]);

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);
const paramsOf = (message: Json): Json => (isRecord(message['params']) ? message['params'] : {});

/** What a call is called in a sentence: a tool by its name, anything else by its method. */
export function callName(call: Pick<GatewayCall, 'method' | 'params'>): string {
  const { name, uri } = call.params;
  if (call.method === 'tools/call' && typeof name === 'string') return name;
  return typeof uri === 'string' ? `${call.method} ${uri}` : call.method;
}

function counted(names: readonly string[], one: string, many: string): string {
  const shown = [...new Set(names)].slice(0, 5).join(', ');
  return `${names.length} ${names.length === 1 ? one : many} (${shown})`;
}

/** The calls of one case. */
export class GatewayCase {
  /** In the order they arrived. */
  readonly calls: GatewayCall[] = [];
  /** @internal */ readonly waiting = new Set<Asked>();
  /** @internal */ readonly late: string[] = [];
  /** @internal */ readonly unreadable: string[] = [];
  /** @internal */ readonly unserved = new UnservedRequests();
  /** @internal Sessions the server opened while this case ran. */
  readonly opened = new Set<string>();
  /** @internal Cases whose sessions were used in this one. */
  readonly borrowed = new Set<GatewayCase>();
  /** @internal */ sharedConnection = false;
  /** @internal */ lastArrival = 0;
  private unanswered: string[] = [];

  /** @internal */
  constructor(
    private readonly finish: () => void,
    private readonly quietMs: number,
    private readonly patienceMs: number,
  ) {}

  /**
   * The agent has answered, or run out of time. From here on nothing more is
   * this case's. Resolves once the server has answered what was asked of it and
   * nothing has arrived for a moment, so that the reading that follows sees the
   * work landed.
   */
  async end(): Promise<void> {
    this.finish();
    const over = Date.now();
    while (Date.now() - over < this.patienceMs) {
      const quietSince = Math.max(over, this.lastArrival);
      if (this.waiting.size === 0 && Date.now() - quietSince >= this.quietMs) break;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    this.unanswered = [...this.waiting].map(({ call }) => callName(call));
  }

  /** May turn from nothing to something after `end`, when a call arrives later still. */
  gap(): GatewayGap | undefined {
    const unserved = this.unserved.reason();
    if (unserved !== undefined) return { id: 'unserved_call', reason: unserved, hindered: true };
    if (this.late.length > 0) {
      return {
        id: 'late_call',
        reason: `${counted(this.late, 'call', 'calls')} arrived after the agent had answered`,
      };
    }
    if (this.unanswered.length > 0) {
      return {
        id: 'unanswered_call',
        reason: `${counted(this.unanswered, 'call', 'calls')} had no answer from the server when the case was read`,
      };
    }
    if (this.unreadable.length > 0) {
      return {
        id: 'unreadable_answer',
        reason: `what the server answered could not be read: ${this.unreadable.slice(0, 3).join('; ')}`,
      };
    }
    if (this.sharedConnection) {
      return {
        id: 'shared_connection',
        reason:
          'a call came over a connection the agent had opened for another case, while this one had its own, so whose call it was cannot be told',
      };
    }
    return undefined;
  }
}

export class Gateway {
  private readonly target: URL;
  private http: Server | undefined;
  private boundPort: number;
  private open: GatewayCase | undefined;
  private last: GatewayCase | undefined;
  /** Which case each of the server's sessions was opened in; those from before any case are not here. */
  private readonly sessions = new Map<string, WeakRef<GatewayCase>>();
  private closed = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  /** How many calls have arrived while no case was open. */
  strays = 0;

  constructor(private readonly options: GatewayOptions) {
    this.target = options.target;
    this.boundPort = options.port;
  }

  /** What to give the agent in place of the server's address. */
  get url(): string {
    return `http://127.0.0.1:${this.boundPort}${this.target.pathname}${this.target.search}`;
  }

  /** Starts answering. Takes the port from a standing gateway when one has it. */
  async listen(): Promise<string> {
    if (this.http) return this.url;
    try {
      await this.bind();
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
      await this.takeOver();
    }
    return this.url;
  }

  /**
   * How many calls of the case that ended last the server has yet to answer.
   * The agent is at work on that case for as long as there are any.
   */
  get pending(): number {
    return this.open ? 0 : (this.last?.waiting.size ?? 0);
  }

  /** Calls are this case's from here on. Cases do not overlap. */
  openCase(): GatewayCase {
    if (this.open) throw new Error('The case before this one is still open at the gateway.');
    const opened: GatewayCase = new GatewayCase(
      () => {
        if (this.open === opened) this.open = undefined;
      },
      this.options.quietMs ?? 1_000,
      this.options.patienceMs ?? 15_000,
    );
    this.open = opened;
    this.last = opened;
    return opened;
  }

  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retry);
    await this.release();
  }

  // --------------------------------------------------------------- the address

  private async bind(): Promise<void> {
    const http = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        if (response.headersSent) response.destroy();
        else refuse(response, 502, `The gateway failed: ${(error as Error).message}`);
      });
    });
    // An event stream may stay open for as long as the agent runs.
    http.requestTimeout = 0;
    await new Promise<void>((resolve, reject) => {
      http.once('error', reject);
      http.listen(this.boundPort, '127.0.0.1', () => {
        http.off('error', reject);
        resolve();
      });
    });
    const address = http.address();
    if (typeof address === 'object' && address) this.boundPort = address.port;
    this.http = http;
  }

  /** Stops answering and gives the port back, until `listen` is called again. */
  async release(): Promise<void> {
    const http = this.http;
    this.http = undefined;
    if (!http) return;
    await new Promise<void>((resolve) => {
      http.close(() => resolve());
      // Connections kept open would go on being answered here, unrecorded.
      http.closeAllConnections();
    });
  }

  private async takeOver(): Promise<void> {
    const given = await fetch(`http://127.0.0.1:${this.boundPort}${CONTROL_PATH}`, {
      method: 'POST',
      headers: { [CONTROL_HEADER]: 'yield' },
      redirect: 'error',
      signal: AbortSignal.timeout(2_000),
    })
      .then((response) => response.status)
      .catch(() => 0);
    if (given === 200) {
      const until = Date.now() + 1_000;
      for (;;) {
        try {
          await this.bind();
          return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE' || Date.now() > until) {
            throw error;
          }
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
      }
    }
    throw new Error(
      given === 409
        ? `Port ${this.boundPort} is held by a RigorRun gateway that is recording another run. Let it finish first.`
        : `Port ${this.boundPort} on this machine is taken by another program, so the gateway cannot answer there.`,
    );
  }

  /** Gives the port up, and takes it back once nobody else has it. */
  private yieldPort(): void {
    void this.release();
    const again = () => {
      if (this.closed) return;
      this.bind().catch(() => {
        this.retry = setTimeout(again, 250);
      });
    };
    this.retry = setTimeout(again, 1_500);
  }

  // --------------------------------------------------------------- forwarding

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    if (!hostIsLocal(request.headers.host)) return refuse(response, 403, 'forbidden host');
    const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (pathname === CONTROL_PATH) return this.control(request, response);
    if (bare(pathname) !== bare(this.target.pathname)) {
      // Whatever else the server has at this origin would pass unread.
      return refuse(response, 404, `This gateway answers only at ${this.target.pathname}.`);
    }

    const body = await readBody(request);
    if (body === undefined) return refuse(response, 413, 'The request is too large.');
    const sent = this.record(request, body);

    await new Promise<void>((resolve) => {
      const forward = this.target.protocol === 'https:' ? httpsRequest : httpRequest;
      let reader: ReturnType<typeof answerReader> | undefined;
      let status = 0;
      let over = false;
      const finish = async (problem?: string) => {
        if (over) return;
        over = true;
        const end = await reader?.end();
        this.settle(sent, status, end?.text ?? '', problem ?? end?.problem);
        resolve();
      };

      const upstream = forward(
        {
          protocol: this.target.protocol,
          hostname: this.target.hostname.replace(/^\[|\]$/g, ''),
          ...(this.target.port ? { port: this.target.port } : {}),
          method: request.method,
          path: request.url,
          headers: forwarded(request.rawHeaders, this.target.host, body),
          // One connection per request: a kept one can be closed by the server
          // in the moment it is used, and the agent would be told of a failure
          // it never had without the gateway.
          agent: false,
        },
        (answer) => {
          status = answer.statusCode ?? 502;
          // Known now: the answer itself may stay open long after it was given.
          if (!isUnservedStatus(status)) {
            for (const key of sent.requests.keys()) sent.case?.unserved.answer(key);
          }
          const session = answer.headers['mcp-session-id'];
          if (sent.initialize && typeof session === 'string') this.noteSession(session);
          reader = answerReader(answer.headers, (message) => this.received(sent, message));

          response.sendDate = false;
          response.writeHead(status, answer.statusMessage, this.returned(answer.rawHeaders));
          response.flushHeaders();
          answer.on('data', (chunk: Buffer) => {
            reader!.write(chunk);
            if (!response.write(chunk)) {
              answer.pause();
              response.once('drain', () => answer.resume());
            }
          });
          answer.on('end', () => {
            void finish().then(() => response.end());
          });
          answer.on('error', () => {
            void finish('the connection to the server broke off').then(() => response.destroy());
          });
        },
      );
      upstream.on('error', (error: Error) => {
        if (response.headersSent) return;
        void finish().then(() => {
          if (!response.destroyed) {
            refuse(response, 502, `The server could not be reached: ${error.message}`);
          }
        });
      });
      // The agent hung up: so does the gateway, as a direct connection would.
      response.on('close', () => {
        if (over) return;
        upstream.destroy();
        void finish('the agent hung up before the answer was complete');
      });
      upstream.end(body);
    });
  }

  /**
   * The server's headers. A redirect to the server itself is turned to the
   * gateway: many servers answer `/mcp` with one to `/mcp/`, and an agent that
   * followed it as written would go on without the gateway.
   */
  private returned(raw: readonly string[]): string[] {
    const headers = endToEnd(raw);
    for (let i = 0; i < headers.length; i += 2) {
      if (headers[i]!.toLowerCase() !== 'location') continue;
      const to = URL.canParse(headers[i + 1]!) ? new URL(headers[i + 1]!) : undefined;
      if (to?.origin === this.target.origin) {
        headers[i + 1] = `http://127.0.0.1:${this.boundPort}${to.pathname}${to.search}`;
      }
    }
    return headers;
  }

  private control(request: IncomingMessage, response: ServerResponse): void {
    if (request.method !== 'POST' || request.headers[CONTROL_HEADER] !== 'yield') {
      return refuse(response, 404, 'Not found.');
    }
    if (this.options.standing !== true) return refuse(response, 409, 'This gateway is recording.');
    response.writeHead(200, { connection: 'close' });
    response.end(() => this.yieldPort());
  }

  // ---------------------------------------------------------------- recording

  /** Registers what a request asks for, before the server can have answered it. */
  private record(request: IncomingMessage, body: Buffer): Sent {
    const session = headerOf(request, 'mcp-session-id');
    const sent: Sent = {
      ...{ session, case: this.open, requests: new Map() },
      ...{ asked: new Map(), initialize: false, quiet: new Set() },
    };
    if (request.method !== 'POST' || body.length === 0) return sent;
    let messages: unknown[];
    try {
      messages = listOf(JSON.parse(body.toString('utf8')));
    } catch {
      this.open?.unreadable.push('the agent sent something that was not JSON');
      return sent;
    }
    const as = askedAs(request);
    for (const message of messages) {
      if (!isRecord(message) || typeof message['method'] !== 'string') continue;
      const { method } = message as { method: string };
      // An agent that is not let in has no call to show for it.
      if (method === 'notifications/initialized' || !method.startsWith('notifications/')) {
        const asks = { method, params: paramsOf(message) };
        sent.requests.set(as + requestKey(asks), asks);
      }
      if (method.startsWith('notifications/')) continue;
      // A request without an id is not allowed one, and a lenient server may
      // still do what it says. No answer will name it, and that is then known.
      const id = message['id'] ?? null;
      if (method === 'initialize') sent.initialize = true;
      if (NO_DATA.has(method)) {
        sent.quiet.add(id);
        continue;
      }
      const call: GatewayCall = {
        method,
        from: 'agent',
        params: paramsOf(message),
        at: Date.now(),
      };
      const asked: Asked = { call, case: this.open ?? this.last, session, id };
      sent.asked.set(id, asked);
      if (asked.case) {
        asked.case.lastArrival = call.at;
        asked.case.waiting.add(asked);
      }
      if (this.open) {
        this.open.calls.push(call);
      } else {
        this.strays += 1;
        this.last?.late.push(callName(call));
      }
    }
    return sent;
  }

  private noteSession(session: string): void {
    if (!this.open) return;
    this.sessions.set(session, new WeakRef(this.open));
    this.open.opened.add(session);
    this.compareSessions(this.open);
  }

  /** Counted once the server took the call: a session it no longer knows proves nothing. */
  private noteUse({ session, case: used }: Asked): void {
    const from = session === undefined ? undefined : this.sessions.get(session)?.deref();
    if (!from || !used || from === used) return;
    used.borrowed.add(from);
    this.compareSessions(used);
  }

  /**
   * An agent that keeps one connection uses it in every case, and that is fine.
   * One that opened a connection for this case, and was also heard on one from
   * an earlier case, may still be at work on that case.
   */
  private compareSessions(current: GatewayCase): void {
    if (current.opened.size === 0 || current.borrowed.size === 0) return;
    current.sharedConnection = true;
    for (const earlier of current.borrowed) earlier.sharedConnection = true;
  }

  private received(sent: Sent, message: unknown): void {
    for (const part of listOf(message)) {
      if (!isRecord(part)) continue;
      const { id } = part;
      if (typeof part['method'] === 'string') {
        // The server speaking first: a log line, a question to the agent's model.
        const [first] = sent.asked.values();
        const owner = first ? first.case : this.open;
        const params = paramsOf(part);
        if (owner && owner === this.open && Object.keys(params).length > 0) {
          owner.calls.push({
            method: part['method'],
            from: 'server',
            params: {},
            at: Date.now(),
            answer: { result: params },
          });
        }
        continue;
      }
      if (!('result' in part) && !('error' in part)) continue;
      if (sent.quiet.has(id)) continue;
      // An answer may also come on another stream of the same session.
      const asked = sent.asked.get(id) ?? this.waitingFor(sent.session, id);
      if (!asked) continue;
      asked.call.answer =
        'result' in part ? { result: part['result'] } : { error: errorText(part['error']) };
      asked.case?.waiting.delete(asked);
      this.noteUse(asked);
    }
  }

  private waitingFor(session: string | undefined, id: unknown): Asked | undefined {
    // `last` is the open case while there is one.
    return [...(this.last?.waiting ?? [])].find(
      (asked) => asked.session === session && asked.id === id,
    );
  }

  /** The HTTP answer is over; `text` is what it said when it was no event stream. */
  private settle(sent: Sent, status: number, text: string, problem: string | undefined): void {
    const refused = status === 0 || status >= 300;
    const said =
      (status === 0 ? 'the server could not be reached' : `HTTP ${status}`) +
      (text === '' ? '' : `: ${text}`);
    // An agent that hung up first says nothing of the server.
    if (status === 0 ? problem === undefined : isUnservedStatus(status)) {
      for (const [key, request] of sent.requests) {
        sent.case?.unserved.turnAway(key, callName(request), said);
      }
    }
    for (const asked of sent.asked.values()) {
      const { call } = asked;
      if (call.answer) continue;
      if (refused && (text !== '' || problem === undefined)) {
        // The agent was given this and nothing else.
        call.answer = { error: said };
      } else if (!refused && problem === undefined && asked.session !== undefined) {
        // It may still come on another stream of the same session.
        continue;
      } else {
        const why = problem ?? 'the answer ended without a result';
        call.answer = { error: why };
        asked.case?.unreadable.push(`${callName(call)}: ${why}`);
      }
      asked.case?.waiting.delete(asked);
    }
  }
}

/**
 * The address and headers a request came with, as a digest: a server may be
 * told the tenant by them, and nothing but the digest is kept.
 */
function askedAs(request: IncomingMessage): string {
  const headers = endToEnd(request.rawHeaders);
  const steady = headers.flatMap((name, i) =>
    i % 2 === 0 && !EVER_NEW.has(name.toLowerCase()) ? [[name.toLowerCase(), headers[i + 1]]] : [],
  );
  return createHash('sha256')
    .update(JSON.stringify([request.url, steady.map(String).sort()]))
    .digest('hex');
}

/** The same for two messages that ask for the same thing. */
function requestKey({ method, params }: Pick<GatewayCall, 'method' | 'params'>): string {
  // What a client says about itself and the request, not what it asks for.
  const { _meta, ...asks } = params;
  return JSON.stringify(method === 'initialize' ? [method] : [method, asks]);
}

/** A call on its way: whose it is, and how its answer will name it. */
interface Asked {
  call: GatewayCall;
  case: GatewayCase | undefined;
  session: string | undefined;
  id: unknown;
}

/** What one HTTP request asked for. */
interface Sent {
  session: string | undefined;
  /** The case that was open when it came. */
  case: GatewayCase | undefined;
  /**
   * Everything it asked for, whether or not the answer holds data, by a key
   * that the same thing asked again has too.
   */
  requests: Map<string, Pick<GatewayCall, 'method' | 'params'>>;
  asked: Map<unknown, Asked>;
  /** Requests whose answers hold nobody's data. */
  quiet: Set<unknown>;
  initialize: boolean;
}

function errorText(error: unknown): string {
  if (!isRecord(error)) return String(error);
  const { message, data } = error;
  const detail = data === undefined ? '' : ` ${JSON.stringify(data)}`;
  return `${typeof message === 'string' ? message : 'error'}${detail}`;
}

function refuse(response: ServerResponse, status: number, error: string): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ error }));
}

const bare = (pathname: string) => pathname.replace(/\/$/, '');

function headerOf(request: IncomingMessage, name: string): string | undefined {
  const value = request.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

async function readBody(request: IncomingMessage): Promise<Buffer | undefined> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_REQUEST_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

/** The headers of a message that are the message's own, in the order and spelling they came in. */
function endToEnd(raw: readonly string[]): string[] {
  const pairs = raw.flatMap((name, i): [string, string][] =>
    i % 2 === 0 ? [[name, raw[i + 1] ?? '']] : [],
  );
  const named = pairs
    .filter(([name]) => name.toLowerCase() === 'connection')
    .flatMap(([, value]) => value.split(',').map((part) => part.trim().toLowerCase()));
  const dropped = new Set([...HOP_BY_HOP, ...named]);
  return pairs.filter(([name]) => !dropped.has(name.toLowerCase())).flat();
}

/** The agent's headers, addressed to the server. */
function forwarded(raw: readonly string[], host: string, body: Buffer): string[] {
  const kept = endToEnd(raw);
  const out: string[] = ['Host', host];
  for (let i = 0; i < kept.length; i += 2) {
    const name = kept[i]!.toLowerCase();
    // The body is sent whole, so its length is known and nothing waits for a go-ahead.
    if (name === 'host' || name === 'content-length' || name === 'expect') continue;
    out.push(kept[i]!, kept[i + 1]!);
  }
  if (body.length > 0) out.push('Content-Length', String(body.length));
  return out;
}
