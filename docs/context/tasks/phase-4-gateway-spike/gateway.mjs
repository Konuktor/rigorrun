// Phase 4 spike, not product code: a transparent recording gateway in front of an MCP server.
// It forwards every request with the caller's own headers and notes each tools/call with its
// answer. On each /_twin/seed (a new ticket) it saves the calls beside the twin's own dump.
//   node gateway.mjs <port> <upstream, e.g. http://127.0.0.1:12113> <out.jsonl>
import http from 'node:http';
import { appendFileSync } from 'node:fs';

const [, , port, upstream, out] = process.argv;
const target = new URL(upstream);
let calls = [];
let open = false;

function forward(method, path, headers, body) {
  return new Promise((resolve, reject) => {
    const length = body?.length ? { 'content-length': body.length } : {};
    const request = http.request(
      {
        host: target.hostname,
        port: target.port,
        method,
        path,
        headers: { ...headers, host: target.host, ...length },
      },
      (response) => {
        const parts = [];
        response.on('data', (part) => parts.push(part));
        response.on('end', () =>
          resolve({
            status: response.statusCode,
            headers: response.headers,
            body: Buffer.concat(parts),
          }),
        );
      },
    );
    request.on('error', reject);
    if (body?.length) request.write(body);
    request.end();
  });
}

function messages(text, type = '') {
  try {
    if (!type.includes('event-stream')) return [JSON.parse(text)].flat();
    return text
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => JSON.parse(line.slice(5)));
  } catch {
    return [];
  }
}

async function finish() {
  if (!open) return;
  const dump = JSON.parse((await forward('GET', '/_twin/dump', {})).body.toString());
  appendFileSync(out, `${JSON.stringify({ dump, calls })}\n`);
  open = false;
  calls = [];
}

http
  .createServer(async (request, response) => {
    const parts = [];
    for await (const part of request) parts.push(part);
    const body = Buffer.concat(parts);
    if (request.url === '/_finish') {
      await finish();
      response.end('ok');
      return;
    }
    const seeding = request.url === '/_twin/seed';
    if (seeding) await finish();
    const answer = await forward(request.method, request.url, request.headers, body);
    if (seeding) open = true;
    if (request.url.startsWith('/mcp') && request.method === 'POST') {
      const answers = messages(answer.body.toString(), answer.headers['content-type']);
      for (const asked of messages(body.toString())) {
        if (asked.method !== 'tools/call') continue;
        const result = answers.find((message) => message.id === asked.id)?.result ?? null;
        calls.push({ tool: asked.params.name, args: asked.params.arguments ?? {}, result });
      }
    }
    const headers = { ...answer.headers, 'content-length': answer.body.length };
    delete headers['transfer-encoding'];
    response.writeHead(answer.status, headers);
    response.end(answer.body);
  })
  .listen(Number(port), '127.0.0.1', () => console.log(`gateway on ${port}`));
