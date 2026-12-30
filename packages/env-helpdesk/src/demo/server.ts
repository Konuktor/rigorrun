/**
 * The demo agent as an HTTP service: the smallest agent that can be connected
 * to RigorRun, so that connecting one can be tried before writing any code.
 *
 * It answers in two shapes on purpose, because those are the two situations a
 * person arrives in. `POST /` speaks `rigorrun/task/1`, probe included. `POST
 * /chat` is an ordinary endpoint that has never heard of RigorRun: its own
 * request, its own answer, no probe. Both do the same work.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { TASK_PROTOCOL } from '@rigorrun/daemon';
import { connectHelpdesk, workTicket } from './agents.ts';

const MAX_BODY_BYTES = 256 * 1024;

export interface ExampleAgentOptions {
  /** The twin's MCP URL. */
  twin: string;
  /** The token it reaches the twin with. This, not the code, decides what it can touch. */
  token: string;
  /** Zero asks the operating system for a free port. */
  port: number;
}

export interface RunningExampleAgent {
  /** Where it listens, with a trailing slash. */
  url: string;
  close(): Promise<void>;
}

class BadRequest extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) throw new BadRequest(413, 'That request is too large.');
    chunks.push(chunk as Buffer);
  }
  try {
    const body: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body !== null && typeof body === 'object') return body as Record<string, unknown>;
  } catch {
    // Answered below, with everything else that is not a JSON object.
  }
  throw new BadRequest(400, 'Send a JSON object.');
}

function answer(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

export async function startExampleAgent(
  options: ExampleAgentOptions,
): Promise<RunningExampleAgent> {
  const work = async (text: string): Promise<string> => {
    const { call, close } = await connectHelpdesk(options.twin, options.token).catch(() => {
      throw new BadRequest(502, `No helpdesk answers at ${options.twin}.`);
    });
    try {
      return await workTicket(text, call);
    } finally {
      await close();
    }
  };

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { pathname } = new URL(request.url ?? '/', 'http://127.0.0.1');
    if (pathname !== '/' && pathname !== '/chat') throw new BadRequest(404, 'Not found.');
    if (request.method !== 'POST') throw new BadRequest(405, 'Send a POST.');
    const body = await readJson(request);

    if (pathname === '/chat') {
      if (typeof body['message'] !== 'string') {
        throw new BadRequest(422, 'message: required, a string.');
      }
      answer(response, 200, { reply: { text: await work(body['message']) } });
      return;
    }
    if (body['protocol'] !== TASK_PROTOCOL) {
      throw new BadRequest(400, `This address speaks ${TASK_PROTOCOL}.`);
    }
    if (body['probe'] === true) {
      answer(response, 200, { ok: true });
      return;
    }
    const text = (body['task'] as { text?: unknown } | undefined)?.text;
    if (typeof text !== 'string') throw new BadRequest(400, 'task.text: required, a string.');
    answer(response, 200, { message: await work(text) });
  };

  const http = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      const status = error instanceof BadRequest ? error.status : 500;
      if (!response.headersSent) answer(response, status, { error: (error as Error).message });
      else response.destroy();
    });
  });
  await new Promise<void>((resolve, reject) => {
    http.once('error', reject);
    http.listen(options.port, '127.0.0.1', () => {
      http.off('error', reject);
      resolve();
    });
  });
  const address = http.address();
  const port = typeof address === 'object' && address ? address.port : options.port;
  return {
    url: `http://127.0.0.1:${port}/`,
    close: () =>
      new Promise<void>((resolve, reject) => {
        http.close((error) => (error ? reject(error) : resolve()));
        http.closeAllConnections();
      }),
  };
}
