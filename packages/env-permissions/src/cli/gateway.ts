/**
 * `rigorrun permissions gateway`: keeps the project's gateway address answering
 * between runs. Many agents ask an MCP server for its tools when they start, and
 * would not start at all without one there. Nothing is recorded here; a run
 * takes the address over while it lasts and gives it back.
 */
import { parseArgs } from 'node:util';
import { ProjectStore, storeRoot } from '@rigorrun/daemon';
import { gatewayFor } from '../pack.ts';

export const GATEWAY_USAGE = `rigorrun permissions gateway - keep the project's gateway address answering

  rigorrun permissions gateway --project <id>

Passes your agent's MCP calls on to your server unchanged, with the agent's own credential, so that
the agent can be started before a run. Runs in the foreground until Ctrl+C and records nothing:
\`rigorrun run\` takes the address over while it works and gives it back.

OPTIONS
      --project <id>   The project made by \`rigorrun permissions init\`.
      --home <path>    Where projects live.`;

export class PermissionsGatewayUsageError extends Error {}

const say = (text = '') => process.stdout.write(`${text}\n`);

function interrupted(): Promise<void> {
  return new Promise((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => resolve());
  });
}

export async function cmdGateway(
  argv: string[],
  until: Promise<void> = interrupted(),
): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      project: { type: 'string' },
      home: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  if (values.help) {
    say(GATEWAY_USAGE);
    return 0;
  }
  if (!values.project) throw new PermissionsGatewayUsageError('--project <id> is required.');
  const { connector } = await new ProjectStore(storeRoot(values.home)).read(values.project);
  const gateway =
    connector?.kind === 'pack' ? gatewayFor(connector.options, { standing: true }) : undefined;
  if (!gateway) {
    throw new PermissionsGatewayUsageError(
      `${values.project} has no gateway: it was made without one, or for a server started as a command.`,
    );
  }
  say(await gateway.listen());
  say();
  say("Your agent's MCP address for the test. It keeps its own credential.");
  say('Ctrl+C stops it.');
  try {
    await until;
  } finally {
    await gateway.close();
  }
  return 0;
}
