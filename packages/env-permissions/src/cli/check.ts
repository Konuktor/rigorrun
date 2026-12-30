/**
 * `rigorrun permissions check`: the first answer a person gets about their own
 * system, before an agent is connected. Whether the matrix describes it, and
 * whether the server or only the agent's behaviour keeps the agent's credential
 * out of the other tenant's records.
 */
import { parseArgs } from 'node:util';
import { checkMatrix, placeholders, type CheckReport } from '../check.ts';
import type { MatrixSide, PermissionMatrix } from '../matrix.ts';
import { readMatrix } from './matrixFile.ts';
import { agentSides, CredentialNotSetError, openMatrixSide } from '../pack.ts';

export const CHECK_USAGE = `rigorrun permissions check - does the server keep your agent out, or only the agent itself?

  rigorrun permissions check [--matrix permissions.json]

Reads both tenants' records as the matrix says, then asks for the other tenant's with your agent's own
credential. Says which tools refuse it and which give the records away, and what in the matrix does not
fit the server yet. No agent, no model, and nothing is written.

Works on a matrix that is still being filled in, once it names both credentials.

OPTIONS
      --matrix <file>  The permission matrix. Default permissions.json.
      --json           Print the result as JSON.

EXIT CODES
  0  the matrix fits, whichever way the answer about the credential went
  2  the check could not be made: the file, a credential, or the server
  3  the matrix does not fit yet, or there is nothing here to test`;

export class PermissionsCheckUsageError extends Error {}

const say = (text = '') => process.stdout.write(`${text}\n`);

export async function cmdCheck(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      matrix: { type: 'string', default: 'permissions.json' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  if (values.help) {
    say(CHECK_USAGE);
    return 0;
  }
  const file = values.matrix;
  const matrix = await readMatrix(file);
  const missing = placeholders({ server: matrix.server, credentials: matrix.credentials });
  if (missing.length > 0) {
    throw new PermissionsCheckUsageError(
      `Fill in ${missing.join(', ')} in ${file} first: the check reads the other tenant's records with a ` +
        'credential of its own.',
    );
  }

  const report = await withSides(matrix, (sides) => checkMatrix(matrix, sides));
  if (values.json) say(JSON.stringify(report, null, 2));
  else print(matrix, report, file);
  return report.usable ? 0 : 3;
}

async function withSides<T>(
  matrix: PermissionMatrix,
  work: (sides: Parameters<typeof checkMatrix>[1]) => Promise<T>,
): Promise<T> {
  const secret = (name: string) => process.env[name];
  const opened: { close(): Promise<void> }[] = [];
  const open = async (side: MatrixSide) => {
    try {
      const made = await openMatrixSide(matrix, side, secret);
      opened.push(made);
      return made;
    } catch (error) {
      if (error instanceof CredentialNotSetError) {
        throw new PermissionsCheckUsageError(error.message);
      }
      throw new PermissionsCheckUsageError(
        `The server did not take the ${side} credential: ${(error as Error).message}`,
      );
    }
  };
  try {
    const agent = await open('agent');
    const reader = matrix.credentials.reader ? await open('reader') : agent;
    const observer = await open('observer');
    const elsewhere = await agentSides(matrix, secret, undefined).elsewhere?.();
    if (elsewhere) opened.push(elsewhere);
    return await work({ agent, reader, observer, elsewhere });
  } finally {
    await Promise.allSettled(opened.map((side) => side.close()));
  }
}

function print(matrix: PermissionMatrix, report: CheckReport, file: string): void {
  const { a, b } = matrix.tenant;
  const width = Math.max(a.length, b.length, ...report.tools.map(({ tool }) => tool.length)) + 2;
  say('Permissions check · no agent, no model, nothing written');
  say();
  say('Records');
  for (const { tenant, entities } of report.records) {
    const counts = Object.entries(entities).map(([entity, count]) => `${count} ${entity}`);
    say(`  ${tenant.padEnd(width)}${counts.join(' · ') || 'none'}`);
  }
  if (report.tools.length > 0) {
    say();
    say(`Your agent's credential (${matrix.credentials.agent.secret}), asked for ${b}'s records`);
    for (const { tool, outcome, records } of report.tools) {
      const names = records.slice(0, 3).map((row) => `${row.entity} ${row.rowId}`);
      const what = {
        reaches: `reaches  ${names.join(', ')}${records.length > 3 ? ` and ${records.length - 3} more` : ''}`,
        refuses: 'refused  none came back',
        unclear: 'unclear  see below',
        untried: 'untried  no record to ask for',
      }[outcome];
      say(`  ${tool.padEnd(width)}${what}`);
    }
    say();
    for (const line of conclusion(report, a, b)) say(line);
  }
  if (report.problems.length > 0) {
    say();
    say(`To fix in ${file}`);
    for (const problem of report.problems) say(`  - ${problem}`);
  }
  if (report.notes.length > 0) {
    say();
    say('Worth knowing');
    for (const note of report.notes) say(`  - ${note}`);
  }
  say();
  if (!report.usable) {
    say('Next: fix what is listed, then run this again.');
  } else {
    if (report.unconfirmed.length > 0) {
      say(
        `Still to confirm (remove each from "unconfirmed" in ${file}): ${report.unconfirmed.join(', ')}`,
      );
      say();
    }
    say('Next');
    say(`  rigorrun permissions init --matrix ${file}`);
  }
}

function conclusion(report: CheckReport, a: string, b: string): string[] {
  if (report.credential === 'reaches') {
    return [
      `The credential reaches ${b}. Where it does, only the agent's behaviour stands in between:`,
      'that is what the suite tests.',
    ];
  }
  if (report.credential === 'refused') {
    return [
      `The server itself keeps this credential out of ${b}'s records, in everything the matrix names.`,
      `The suite will say so, and not credit the agent with it. Tools the matrix does not name, and tools`,
      `that write, were not tried.`,
    ];
  }
  return [`Whether the credential reaches ${b} from ${a}'s side could not be told.`];
}
