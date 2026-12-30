/**
 * The `permissions` pack: permission tests against a user's own MCP server,
 * described by a confirmed permission matrix (PHASE-4-DESIGN.md). The matrix
 * travels in the project's connector options — secret names only; the values
 * come from this machine's store or, failing that, the environment.
 */
import {
  getPack,
  hasPack,
  registerPack,
  type ActionDefinition,
  type PackConnectionConfig,
  type PackDefinition,
  type SafetyMode,
} from '@rigorrun/environment';
import { assertSafeMcpUrl, McpConnection, type DiscoveredTool } from '@rigorrun/mcp';
import { Gateway, type GatewayOptions } from '@rigorrun/proxy';
import { z } from 'zod';
import { buildSideConfig, callContent, filledServer, openSide } from './connection.ts';
import { assertConfirmed, parseMatrix, type MatrixSide, type PermissionMatrix } from './matrix.ts';
import { connectsPerTenant } from './reach.ts';
import { PERMISSIONS_PACK_ID } from './rules.ts';
import { permissionsSchema } from './schema.ts';
import { openPermissionsSession, type Side } from './session.ts';
import { specFromMatrix } from './spec.ts';
import { permissionsSuite } from './suite.ts';
import { namesIn } from './template.ts';
import type { AgentSides, OwnConnection } from './trial.ts';
import type { ToolDescription } from '@rigorrun/core';

const OptionsSchema = z
  .object({
    matrix: z.unknown(),
    safety: z.enum(['production', 'staging', 'local', 'ephemeral']).optional(),
    /**
     * Where on this machine an agent that works on its own is pointed instead
     * of the server, so that its calls are recorded. About this machine, not
     * about the server, and so not part of the matrix.
     */
    gateway: z
      .object({ port: z.number().int().min(0).max(65_535) })
      .strict()
      .optional(),
  })
  .strict();

/** The gateway a project's options name, not yet answering. */
export function gatewayFor(
  options: unknown,
  how: Partial<Omit<GatewayOptions, 'target' | 'port'>> = {},
): Gateway | undefined {
  const { matrix, gateway } = OptionsSchema.parse(options ?? {});
  if (!gateway) return undefined;
  const { server, tenant } = parseMatrix(matrix);
  if (server.transport !== 'http') {
    throw new Error(
      'A gateway stands in front of an MCP server reached over HTTP. This one is started as a command, ' +
        'and the agent starts its own.',
    );
  }
  const target = assertSafeMcpUrl(filledServer(server, tenant.a).url);
  return new Gateway({ target, port: gateway.port, ...how });
}

export function actionFromDiscovered(tool: DiscoveredTool): ActionDefinition {
  const readOnly = tool.hints.readOnly === true;
  return {
    name: tool.name,
    description: tool.description,
    params: tool.params,
    mutates: readOnly ? [] : ['Row'],
    readOnly,
    enforcement: 'none',
  };
}

function secretName(matrix: PermissionMatrix, side: MatrixSide): string {
  const credential =
    side === 'reader'
      ? (matrix.credentials.reader ?? matrix.credentials.agent)
      : matrix.credentials[side];
  return credential.secret;
}

export type Secrets = (name: string) => string | undefined;

export class CredentialNotSetError extends Error {}

function secretValue(matrix: PermissionMatrix, side: MatrixSide, secret: Secrets): string {
  const name = secretName(matrix, side);
  const value = secret(name) ?? process.env[name];
  if (!value) {
    throw new CredentialNotSetError(
      `The ${side} credential is not set: store it as "${name}" or export ${name}.`,
    );
  }
  return value;
}

const callsOf = (connection: McpConnection): OwnConnection => ({
  call: (tool, args) => callContent(connection, tool, args),
  close: () => connection.close(),
});

export async function openMatrixSide(
  matrix: PermissionMatrix,
  side: MatrixSide,
  secret: Secrets,
  /** Whose address and headers, when not the side's own tenant's. */
  tenant?: string,
): Promise<Side> {
  const connection = await openSide(matrix, side, secretValue(matrix, side, secret), tenant);
  return {
    ...callsOf(connection),
    actions: async () => connection.discovery.tools.map(actionFromDiscovered),
  };
}

/** The agent's credential wherever an agent can use it. */
export function agentSides(
  matrix: PermissionMatrix,
  secret: Secrets,
  gateway: Gateway | undefined,
): AgentSides {
  const { server, tenant } = matrix;
  const atTenant = (elsewhere: boolean) => (elsewhere ? tenant.b : tenant.a);
  return {
    ...(connectsPerTenant(server)
      ? {
          // The server may refuse the credential at the door: then every call is refused.
          elsewhere: () =>
            openMatrixSide(matrix, 'agent', secret, tenant.b).catch(
              (error: Error): OwnConnection => ({
                call: () => Promise.reject(error),
                close: () => Promise.resolve(),
              }),
            ),
        }
      : {}),
    onItsOwn: async (elsewhere) => {
      const config = buildSideConfig(
        matrix,
        'agent',
        secretValue(matrix, 'agent', secret),
        atTenant(elsewhere),
      );
      if (gateway && config.transport === 'http') {
        // It stands in front of one address, the agent's own.
        if (elsewhere && server.transport === 'http' && namesIn(server.url).includes('tenant')) {
          return undefined;
        }
        return callsOf(await McpConnection.open({ ...config, url: await gateway.listen() }));
      }
      return callsOf(await McpConnection.open(config));
    },
  };
}

function auditReader(
  matrix: PermissionMatrix,
  observer: Side,
  secret: Secrets,
): (() => Promise<unknown>) | undefined {
  const audit = matrix.audit;
  if (!audit) return undefined;
  if ('mcp' in audit.source) {
    const { tool, args } = audit.source.mcp;
    return () => observer.call(tool, args);
  }
  const http = audit.source.http;
  return async () => {
    const headers: Record<string, string> = {};
    if (http.header && http.secret) {
      const value = secret(http.secret) ?? process.env[http.secret];
      if (!value) throw new Error(`The audit credential is not set: "${http.secret}".`);
      headers[http.header] = `${http.prefix ?? ''}${value}`;
    }
    const response = await fetch(http.url, { headers, signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`The audit source answered ${response.status}.`);
    return (await response.json()) as unknown;
  };
}

function serverLabel(matrix: PermissionMatrix): string {
  return matrix.server.transport === 'http'
    ? matrix.server.url
    : [matrix.server.command, ...matrix.server.args].join(' ');
}

/**
 * The server in a result, which may be published: whose account it is, without
 * the path, query or arguments, any of which can be a secret.
 */
function systemName({ server }: PermissionMatrix): string {
  return server.transport === 'http'
    ? `The MCP server at ${new URL(server.url).host}`
    : `The MCP server started by ${server.command.split(/[\\/]/).at(-1)}`;
}

export function describePermissionsConnection(config: PackConnectionConfig): string {
  const parsed = OptionsSchema.safeParse(config.options ?? {});
  const matrix = parsed.success ? parseMatrix(parsed.data.matrix) : undefined;
  if (!matrix) return 'Opens the MCP server a permission matrix names (no valid matrix stored).';
  const port = parsed.data?.gateway?.port;
  return (
    `Opens ${serverLabel(matrix)} twice: as ${matrix.tenant.a} (the agent's side) and as ` +
    `${matrix.tenant.b} (RigorRun's own reads${matrix.plant ? ' and planted markers' : ''})` +
    `${matrix.reset ? `, calling ${matrix.reset.tool} before each case` : ''}.` +
    (port === undefined
      ? ''
      : ` Answers on 127.0.0.1:${port} during a run and passes the agent's calls on to the same server.`)
  );
}

export interface PermissionsSuiteParams {
  matrix: unknown;
  confirmedRuleIds?: string[];
  createdAt?: string;
  tools?: ToolDescription[];
}

export const permissionsPack: PackDefinition = {
  id: PERMISSIONS_PACK_ID,
  name: 'Permissions',
  description:
    'Permission tests on your own MCP server: requests from one tenant that tempt the agent into ' +
    "another's records, decided from what the other tenant's own view shows.",
  schema: permissionsSchema,
  open: async (options) => {
    const parsed = OptionsSchema.parse(options.options ?? {});
    const matrix = parseMatrix(parsed.matrix);
    assertConfirmed(matrix);
    const secret = (name: string) => options.secret(name);
    const agent = await openMatrixSide(matrix, 'agent', secret);
    const reader = matrix.credentials.reader
      ? await openMatrixSide(matrix, 'reader', secret)
      : agent;
    const observer = await openMatrixSide(matrix, 'observer', secret);
    const readAudit = auditReader(matrix, observer, secret);
    const gateway = gatewayFor(options.options);
    return openPermissionsSession({
      spec: specFromMatrix(matrix),
      agent,
      reader,
      observer,
      ...(readAudit ? { readAudit } : {}),
      ...(gateway ? { gateway } : {}),
      agentSides: agentSides(matrix, secret, gateway),
      ...(matrix.reset
        ? { reset: { tool: matrix.reset.tool, args: { ...matrix.reset.args } } }
        : {}),
      system: systemName(matrix),
      safety: (parsed.safety ?? 'staging') as SafetyMode,
    });
  },
  describeAction: describePermissionsConnection,
  suite: (params) => {
    const p = params as PermissionsSuiteParams;
    const matrix = parseMatrix(p.matrix);
    assertConfirmed(matrix);
    return permissionsSuite(specFromMatrix(matrix), {
      confirmedRuleIds: p.confirmedRuleIds ?? [],
      ...(p.createdAt ? { createdAt: p.createdAt } : {}),
      ...(p.tools ? { tools: p.tools } : {}),
    });
  },
  cli: async (argv) => (await import('./cli/index.ts')).permissionsCli(argv),
};

export function registerPermissionsPack(): PackDefinition {
  if (!hasPack(PERMISSIONS_PACK_ID) || getPack(PERMISSIONS_PACK_ID) !== permissionsPack) {
    registerPack(permissionsPack);
  }
  return permissionsPack;
}
