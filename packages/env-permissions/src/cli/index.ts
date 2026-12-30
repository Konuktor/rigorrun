import { cmdCheck, CHECK_USAGE, PermissionsCheckUsageError } from './check.ts';
import { MatrixFileError } from './matrixFile.ts';
import { cmdDraft, DRAFT_USAGE, PermissionsDraftUsageError } from './draft.ts';
import { cmdGateway, GATEWAY_USAGE, PermissionsGatewayUsageError } from './gateway.ts';
import { cmdInit, INIT_USAGE, PermissionsInitUsageError } from './init.ts';

export const PERMISSIONS_USAGE = `rigorrun permissions - permission tests on your own MCP server (v0)

  rigorrun permissions draft --mcp-url <url> --agent-secret <ENV> --apply-header <name>
                                          list the server's tools, write a matrix to edit and confirm
  rigorrun permissions check --matrix permissions.json
                                          whether the matrix fits the server, and whether the server or
                                          only your agent's behaviour keeps it out of the other tenant's
                                          records; no agent, no model, nothing written
  rigorrun permissions init --matrix permissions.json [--yes]
                                          a project that tests your agent against the confirmed matrix
  rigorrun permissions gateway --project <id>
                                          keep the address answering that your agent's calls are
                                          recorded at, so the agent can start before a run

Being built and not qualified: use it to look around, not to clear a release. \`rigorrun gate\`
refuses its suites (exit 3) until it is.

Add --help to a command for its options.`;

export async function permissionsCli(argv: string[]): Promise<number> {
  const [command, ...rest] = argv;
  if (command === undefined || command === '--help' || command === '-h' || command === 'help') {
    process.stdout.write(`${PERMISSIONS_USAGE}\n`);
    return command === undefined ? 2 : 0;
  }
  const run = {
    draft: cmdDraft,
    check: cmdCheck,
    init: cmdInit,
    gateway: (args: string[]) => cmdGateway(args),
  }[command];
  if (!run) {
    process.stderr.write(`Unknown command "permissions ${command}".\n`);
    process.stderr.write('Run `rigorrun permissions --help` for the commands.\n');
    return 2;
  }
  try {
    return await run(rest);
  } catch (error) {
    if (
      error instanceof PermissionsDraftUsageError ||
      error instanceof PermissionsCheckUsageError ||
      error instanceof MatrixFileError ||
      error instanceof PermissionsInitUsageError ||
      error instanceof PermissionsGatewayUsageError ||
      (error as { code?: unknown }).code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION'
    ) {
      process.stderr.write(`${(error as Error).message}\n`);
      return 2;
    }
    throw error;
  }
}

export { CHECK_USAGE, DRAFT_USAGE, GATEWAY_USAGE, INIT_USAGE };
