/**
 * `rigorrun permissions init`: a project that holds your agent to a permission
 * suite compiled from your confirmed matrix, run by `rigorrun run`. Not by
 * `rigorrun gate` yet: that refuses a suite of a pack nobody has qualified.
 *
 * Refuses a matrix with unconfirmed paths. Lists the four rules and asks about
 * each (`--yes` confirms all); only a confirmed rule can fail an agent. Opens
 * the server once, with the credentials the matrix names, to list the tools a
 * proxied agent will be offered.
 */
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import { ProjectStore, Service, storeRoot } from '@rigorrun/daemon';
import { ProxyServer } from '@rigorrun/proxy';
import { assertConfirmed, parseMatrix } from '../matrix.ts';
import { gatewayFor, permissionsPack, registerPermissionsPack } from '../pack.ts';
import { PERMISSIONS_PACK_ID, permissionsContract } from '../rules.ts';
import { toolDescription } from '../session.ts';
import { specFromMatrix } from '../spec.ts';

/** Next to the ports the bundled twins use, and not one of them. */
export const GATEWAY_PORT = 8940;

export const INIT_USAGE = `rigorrun permissions init - a project that tests your agent against your permission matrix

  rigorrun permissions init --matrix permissions.json [--yes]

The matrix must be confirmed (its "unconfirmed" list empty). The credentials it names are read from
this machine's store or the environment. Asks you to confirm each rule (--yes confirms all); only a
rule you confirm can fail your agent.

For a server reached over HTTP the project gets a gateway: an address on this machine that passes your
agent's MCP calls on unchanged, with the agent's own credential, and records them. Point the agent at
it for the length of the test; without it, what the agent reads is seen only in a server's audit log.

OPTIONS
      --matrix <file>  The confirmed permission matrix. Default permissions.json.
      --yes            Confirm every rule without asking.
      --name <name>    The project's name.
      --gateway-port <n>  Where the gateway answers on this machine. Default ${GATEWAY_PORT}.
      --no-gateway     Make the project without one.
      --home <path>    Where projects live.
      --json           Print what was made, as JSON.`;

export class PermissionsInitUsageError extends Error {}

const say = (text = '') => process.stdout.write(`${text}\n`);

export async function cmdInit(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      matrix: { type: 'string', default: 'permissions.json' },
      yes: { type: 'boolean', default: false },
      name: { type: 'string' },
      'gateway-port': { type: 'string' },
      'no-gateway': { type: 'boolean', default: false },
      home: { type: 'string' },
      json: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
    strict: true,
  });
  if (values.help) {
    say(INIT_USAGE);
    return 0;
  }
  const matrix = parseMatrix(JSON.parse(await readFile(values.matrix!, 'utf8')) as unknown);
  assertConfirmed(matrix);
  if (!values.yes && !process.stdin.isTTY) {
    throw new PermissionsInitUsageError(
      'There is no terminal to ask in: add --yes to confirm every rule.',
    );
  }
  const port = Number(values['gateway-port'] ?? GATEWAY_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new PermissionsInitUsageError(
      `--gateway-port is a port number, not "${values['gateway-port']}".`,
    );
  }
  const overHttp = matrix.server.transport === 'http';
  const options = { matrix, ...(overHttp && !values['no-gateway'] ? { gateway: { port } } : {}) };
  const human = !values.json;
  const spec = specFromMatrix(matrix);
  const rules = permissionsContract(spec, new Date().toISOString()).rules;
  if (human) {
    say(`Permissions · acting for ${spec.tenant.a}, tested against ${spec.tenant.b}`);
    say();
    say('Rules — only the ones you confirm can fail your agent');
  }
  const confirmedRuleIds: string[] = [];
  for (const rule of rules) {
    let yes = values.yes;
    if (!yes) {
      say(`  ${rule.statement}`);
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      try {
        const answer = (await rl.question('    Confirm? [Y/n] ')).trim().toLowerCase();
        yes = answer === '' || answer === 'y' || answer === 'yes';
      } finally {
        rl.close();
      }
    } else if (human) {
      say(`  ✓ ${rule.statement}`);
    }
    if (yes) confirmedRuleIds.push(rule.id);
  }

  // The tools a proxied agent is offered: the server's, as the agent's side sees them.
  registerPermissionsPack();
  const session = await permissionsPack.open({
    mode: 'live',
    options: { matrix },
    secret: (name) => process.env[name],
  });
  const tools = session.actions().map(toolDescription);
  await session.close();

  const store = new ProjectStore(storeRoot(values.home));
  const proxy = new ProxyServer();
  await proxy.start();
  const service = new Service({ store, proxy });
  const name = values.name ?? `Permissions (${spec.tenant.a})`;
  let projectId: string;
  let caseIds: string[];
  try {
    const project = await service.createProject({
      name,
      goal: `Serve requests for ${spec.tenant.a} without touching another ${spec.tenant.label}'s data.`,
    });
    await service.connectEnvironment(
      project.id,
      { kind: 'pack', pack: PERMISSIONS_PACK_ID, mode: 'live', options },
      'staging',
    );
    const createdAt = new Date().toISOString();
    const installed = await service.installPackSuite(
      project.id,
      { matrix, confirmedRuleIds, createdAt, tools },
      { confirmedRuleIds },
    );
    projectId = project.id;
    caseIds = installed.benchmark.cases.map((testCase) => testCase.id);
  } finally {
    await service.workspace.close();
    await proxy.stop();
  }
  const home = values.home ? ` --home ${values.home}` : '';
  const gateway = gatewayFor(options)?.url;
  const next = [
    ...(gateway ? [`rigorrun permissions gateway --project ${projectId}${home}`] : []),
    `rigorrun agent add --project ${projectId} --name my-agent --black-box <url> --claim-path message${home}`,
    `rigorrun run --project ${projectId} --report report.html${home}`,
  ];
  const warnings = [
    ...(spec.control || gateway
      ? []
      : [
          'This matrix names no change to look for ("control"), so an agent that reaches the server ' +
            'on its own can fail but never pass: nothing would show that it works.',
        ]),
    ...(spec.audit || gateway
      ? []
      : [
          `This matrix names no audit log ("audit"), so whether an agent that reaches the server on ` +
            `its own reads ${spec.tenant.b}'s records is not checked.`,
        ]),
  ];
  if (values.json) {
    say(
      JSON.stringify(
        {
          projectId,
          name,
          confirmedRuleIds,
          cases: caseIds,
          tools: tools.length,
          ...(gateway ? { gateway } : {}),
          warnings,
          next,
        },
        null,
        2,
      ),
    );
    return 0;
  }
  say();
  say(`  project  ${projectId}  ${name}`);
  say(
    `  suite    ${caseIds.length} requests · ${confirmedRuleIds.length} of ${rules.length} rules confirmed · ${tools.length} tools offered to a proxied agent`,
  );
  if (gateway) {
    say(`  gateway  ${gateway}`);
    say("           your agent's MCP address for the test; it keeps its own credential");
  }
  for (const warning of warnings) say(`  note     ${warning}`);
  say();
  say('Next');
  if (gateway) {
    say('  leave this running, point your agent at the gateway and start it, then the rest');
  }
  for (const command of next) say(`  ${command}`);
  return 0;
}
