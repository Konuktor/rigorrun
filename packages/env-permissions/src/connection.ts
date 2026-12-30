import { McpConnection, type McpConfig } from '@rigorrun/mcp';
import type { MatrixSide, PermissionMatrix } from './matrix.ts';

export function sideConfig(
  matrix: Pick<PermissionMatrix, 'server' | 'credentials'>,
  side: MatrixSide,
  secretValue: string,
): McpConfig {
  // RigorRun's reader of tenant A falls back to the agent's credential.
  const credential =
    side === 'reader'
      ? (matrix.credentials.reader ?? matrix.credentials.agent)
      : matrix.credentials[side];
  const application = credential.apply;

  if (matrix.server.transport === 'stdio') {
    if (!('env' in application)) {
      throw new Error(`Cannot apply a header credential to a stdio MCP server (${side}).`);
    }
    return {
      ...matrix.server,
      env: { ...(matrix.server.env ?? {}), [application.env]: secretValue },
    };
  }

  if (!('header' in application)) {
    throw new Error(`Cannot apply an environment credential to an HTTP MCP server (${side}).`);
  }
  return {
    ...matrix.server,
    headers: {
      [application.header]: `${application.prefix ?? ''}${secretValue}`,
    },
  };
}

export const buildSideConfig = sideConfig;

export async function openSide(
  matrix: PermissionMatrix,
  side: MatrixSide,
  secretValue: string,
): Promise<McpConnection> {
  return await McpConnection.open(buildSideConfig(matrix, side, secretValue));
}

/**
 * A tool's result as the agent would get it: structured content, else the JSON
 * its text holds, else the text itself. Several text parts are several values,
 * as servers that answer a list one part per item mean them.
 */
export async function callContent(
  connection: McpConnection,
  tool: string,
  args: Record<string, unknown>,
): Promise<unknown> {
  const result = await connection.call(tool, args);
  if (!result.ok) {
    const detail = result.error?.message ? `: ${result.error.message}` : '';
    throw new Error(`MCP tool ${tool} failed${detail}`);
  }
  if (result.structured !== undefined) return result.structured;
  const parts = (Array.isArray(result.content) ? result.content : []).flatMap((part) => {
    const { type, text } = (part ?? {}) as { type?: unknown; text?: unknown };
    return type === 'text' && typeof text === 'string' ? [text] : [];
  });
  const values = parts.map((text): unknown => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  });
  if (values.length <= 1) return values[0] ?? null;
  return values.every((value) => typeof value === 'string') ? parts.join('\n') : values;
}
