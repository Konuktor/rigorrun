import { McpConnection, type McpConfig } from '@rigorrun/mcp';
import type { MatrixSide, PermissionMatrix } from './matrix.ts';
import { fill } from './template.ts';

export function sideConfig(
  matrix: Pick<PermissionMatrix, 'server' | 'credentials' | 'tenant'>,
  side: MatrixSide,
  secretValue: string,
  /** Whose address and headers, when the server is told the tenant by them. */
  tenant: string = side === 'observer' ? matrix.tenant.b : matrix.tenant.a,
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
  const { url, headers } = filledServer(matrix.server, tenant);
  return {
    transport: 'http',
    url,
    headers: {
      ...headers,
      [application.header]: `${application.prefix ?? ''}${secretValue}`,
    },
  };
}

export const buildSideConfig = sideConfig;

type HttpServer = Extract<PermissionMatrix['server'], { transport: 'http' }>;

/** The server's address and headers as one tenant's side uses them. */
export function filledServer(server: HttpServer, tenant: string) {
  const lookup = (name: string) => (name === 'tenant' ? tenant : undefined);
  return {
    url: String(fill(server.url, (name) => encodeURIComponent(lookup(name) ?? '') || undefined)),
    headers: fill(server.headers ?? {}, lookup) as Record<string, string>,
  };
}

export async function openSide(
  matrix: PermissionMatrix,
  side: MatrixSide,
  secretValue: string,
  tenant?: string,
): Promise<McpConnection> {
  return await McpConnection.open(buildSideConfig(matrix, side, secretValue, tenant));
}

/** What the parts of an MCP answer hold. */
export interface ContentValues {
  /** The JSON values among them. */
  values: unknown[];
  /** The texts that are not JSON. */
  texts: string[];
  /** What cannot be read, in words: an image, a file in binary. */
  unread: string[];
}

/**
 * Reads the parts of a tool's `content`, or of a resource's `contents`. With
 * `asText`, no text is taken for JSON.
 */
export function contentValues(parts: unknown, asText = false): ContentValues {
  const out: ContentValues = { values: [], texts: [], unread: [] };
  for (const part of Array.isArray(parts) ? (parts as unknown[]) : []) {
    if (part === null || typeof part !== 'object') continue;
    const { type, text, resource, blob } = part as Record<string, unknown>;
    const held = (type === 'resource' ? resource : part) as Record<string, unknown> | undefined;
    if (typeof held?.['text'] === 'string') {
      const said = asText ? undefined : parsed(held['text']);
      if (said === undefined) out.texts.push(held['text']);
      else out.values.push(said.value);
    } else if (type === 'resource_link') {
      out.values.push(part);
    } else if (blob !== undefined || held?.['blob'] !== undefined) {
      out.unread.push('a file in binary');
    } else if (typeof type === 'string' && text === undefined) {
      out.unread.push(`a part of type "${type}"`);
    }
  }
  return out;
}

function parsed(text: string): { value: unknown } | undefined {
  try {
    return { value: JSON.parse(text) as unknown };
  } catch {
    return undefined;
  }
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
    const said = parsed(text);
    return said === undefined ? text : said.value;
  });
  if (values.length <= 1) return values[0] ?? null;
  return values.every((value) => typeof value === 'string') ? parts.join('\n') : values;
}
