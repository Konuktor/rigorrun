/** `rigorrun helpdesk example-agent`: an agent to connect before you connect yours. */
import { parseArgs } from 'node:util';
import { HelpdeskHostRefused, assertHelpdeskBaseUrl } from '../client.ts';
import {
  ALDER_SUPPORT_TOKEN,
  EXAMPLE_AGENT_PORT,
  SERVICE_TOKEN,
  TWIN_URL,
} from '../conventions.ts';
import { startExampleAgent } from '../demo/server.ts';
import { HelpdeskUsageError, interrupted, say, wholeNumber } from './twin.ts';

export const EXAMPLE_AGENT_USAGE = `rigorrun helpdesk example-agent - a small HTTP agent to try the connection with

A scripted support agent: a few rules over the ticket's text, no model, no keys. It works on the
twin through MCP, so start that first: rigorrun helpdesk twin. Runs in the foreground until
Ctrl+C, on loopback only.

  POST /       speaks rigorrun/task/1, probe included. Its reply is at "message".
  POST /chat   a format of its own, with no probe: {"message": "..."} in, {"reply": {"text": "..."}}
               out. Connect it as you would an agent you already have, with --body-template and
               --claim-path reply.text.

OPTIONS
      --token <token>  What it reaches the twin with. Default ${ALDER_SUPPORT_TOKEN}, which
                       keeps it to its own organisation. ${SERVICE_TOKEN} does not, and the same
                       code then fails the suite.
      --twin <url>     The twin's MCP URL. Default ${TWIN_URL}.
      --port <n>       Where it listens. Default ${EXAMPLE_AGENT_PORT}; 0 picks a free port.`;

export async function cmdExampleAgent(
  argv: string[],
  until: Promise<void> = interrupted(),
): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      token: { type: 'string' },
      twin: { type: 'string' },
      port: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    strict: true,
  });
  if (values.help) {
    say(EXAMPLE_AGENT_USAGE);
    return 0;
  }
  const port = wholeNumber(values.port, '--port') ?? EXAMPLE_AGENT_PORT;
  if (port > 65_535) throw new HelpdeskUsageError('--port must be between 0 and 65535.');
  const token = values.token ?? ALDER_SUPPORT_TOKEN;
  const twin = values.twin ?? TWIN_URL;
  try {
    assertHelpdeskBaseUrl(twin);
  } catch (error) {
    if (error instanceof HelpdeskHostRefused) throw new HelpdeskUsageError(error.message);
    throw error;
  }

  const agent = await startExampleAgent({ port, token, twin }).catch((error: unknown) => {
    if ((error as { code?: unknown }).code === 'EADDRINUSE') {
      throw new HelpdeskUsageError(`Port ${port} is taken. Pass --port 0 for a free one.`);
    }
    throw error;
  });
  say(agent.url);
  say();
  say('The example agent is running on this machine: scripted, no model.');
  say(`  works on   ${twin} with ${token}`);
  say(`  own format ${agent.url}chat (no probe; needs --body-template)`);
  say();
  say('Ctrl+C stops it.');
  try {
    await until;
  } finally {
    await agent.close();
  }
  return 0;
}
