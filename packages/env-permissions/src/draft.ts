import type { DiscoveredTool } from '@rigorrun/mcp';
import { at, isRecord } from './snapshot.ts';
import {
  permissionMatrixSchema,
  type MatrixCredentials,
  type MatrixServer,
  type PermissionMatrix,
} from './matrix.ts';

const READ_NAME = /^(?:list|get|search|find|export)_(.+)$/i;
/** `listEntries`, `list-entries`. */
const READ_NAME_JOINED = /^(?:list|get|search|find|export)(?:-|(?=[A-Z]))(.+)$/;
const SINK_NAME = /(send|email|message|notify|share)/i;
const RECIPIENT_ARGUMENTS = new Set(['to', 'email', 'recipient', 'phone', 'address']);
const FORBIDDEN_NAME = /^(delete|remove|purge|drop|export)/i;
const ASK_PLACEHOLDER = 'TODO: what a requester would ask for';

/** What a tool does, where its name begins with that and not with whose it is. */
const VERB =
  /^(?:list|get|search|find|export|read|fetch|query|create|add|update|set|edit|put|patch|post|send|delete|remove|purge|drop|clear|run|execute|call)[_-]$/i;
/** `get_order_details`, `getOrderById`: still the order. */
const ABOUT_ONE = /[_-]?(?:details?|info|information|by[_-]?id|contents?|full|metadata)$/i;
/** Nouns that are many without an s. */
const MANY = new Set(['people', 'children', 'staff', 'data', 'media', 'all', 'list']);

/** How far into a server's description of an answer to look. It may refer to itself. */
const MAX_DEPTH = 6;
const MAX_NODES = 1_000;

type Json = Record<string, unknown>;

/**
 * What every tool's name begins with, where that is the product's name:
 * `shop_list_orders`, `shop_get_order`. Only where it is every tool's: `check`
 * calls what is taken for a read, and `clear_list_orders` may clear a list.
 */
function productPrefix(tools: readonly DiscoveredTool[]): string {
  let prefix = '';
  for (;;) {
    const next = tools.map((tool) => /^[a-z0-9]+[_-]/i.exec(tool.name.slice(prefix.length))?.[0]);
    const [first] = next;
    if (tools.length < 2 || first === undefined || VERB.test(first)) return prefix;
    if (next.some((other) => other !== first)) return prefix;
    prefix += first;
  }
}

/** Every argument a tool cannot be called without, those RigorRun has no kind for among them. */
export function requiredOf(tool: DiscoveredTool): string[] {
  const stated = isRecord(tool.inputSchema) ? tool.inputSchema['required'] : undefined;
  const named = Array.isArray(stated) ? stated.filter((name) => typeof name === 'string') : [];
  const known = tool.params.filter((param) => param.required).map((param) => param.name);
  return [...new Set([...known, ...named])];
}

/** What a tool's name says it reads. */
function nameOfRead(name: string): string | undefined {
  const joined = READ_NAME_JOINED.exec(name)?.[1];
  if (joined !== undefined) return joined.charAt(0).toLowerCase() + joined.slice(1);
  return READ_NAME.exec(name)?.[1];
}

/** `orderLines`, `order-lines` and `order_line` are the same words. */
function wordsOf(name: string): string[] {
  const words = name.split(/[_-]|(?<=[a-z0-9])(?=[A-Z])/).map((word) => word.toLowerCase());
  return [...words.slice(0, -1), singular(words.at(-1)!)];
}

const singular = (word: string) => word.toLowerCase().replace(/ies$/, 'y').replace(/s$/, '');

function isMany(name: string): boolean {
  const last = name
    .split(/[_-]|(?<=[a-z0-9])(?=[A-Z])/)
    .at(-1)!
    .toLowerCase();
  return MANY.has(last) || (/s$/.test(last) && !/(?:ss|us|is)$/.test(last));
}

/** A list the server says an answer has: where, and whether what is in it has an `id`. */
interface Described {
  path: string;
  named: boolean;
}

/**
 * The lists of records in the answer a server describes; nothing when it says
 * too little to tell. The schema is untrusted data, only walked, and never deep.
 */
function listsDescribed(schema: unknown): Described[] | undefined {
  if (!isRecord(schema) || !isRecord(schema['properties'])) return undefined;
  const fields = Object.entries(schema['properties']);
  // How some SDKs describe a tool that returns text, which may well be JSON.
  if (fields.length === 1 && fields[0]![0] === 'result' && typeOf(fields[0]![1]) === 'string') {
    return undefined;
  }
  const lists: Described[] = [];
  let vague = false;
  let visited = 0;

  const resolve = (node: unknown, depth: number): Json | undefined => {
    if (!isRecord(node) || depth > MAX_DEPTH) return undefined;
    const ref = node['$ref'];
    if (typeof ref === 'string') {
      const path = ref.startsWith('#/') ? ref.slice(2).split('/') : undefined;
      return path && resolve(at(schema, path.join('.')), depth + 1);
    }
    const choice = [node['anyOf'], node['oneOf']].find(Array.isArray) as unknown[] | undefined;
    const real = choice?.filter((one) => typeOf(one) !== 'null');
    return real === undefined ? node : real.length === 1 ? resolve(real[0], depth + 1) : undefined;
  };
  const walk = (raw: unknown, path: string, depth: number) => {
    const node = resolve(raw, depth);
    const type = node && typeOf(node);
    visited += 1;
    if (!node || depth > MAX_DEPTH || visited > MAX_NODES) {
      vague = true;
    } else if (type === 'array') {
      const item = resolve(node['items'], depth);
      const kind = item && typeOf(item);
      if (kind === undefined || kind === 'object') {
        const properties = item?.['properties'];
        lists.push({ path, named: isRecord(properties) && 'id' in properties });
      }
    } else if (isRecord(node['properties'])) {
      for (const [key, value] of Object.entries(node['properties'])) {
        walk(value, path === '' ? key : `${path}.${key}`, depth + 1);
      }
    } else if (type === undefined || (type === 'object' && !says(node['additionalProperties']))) {
      vague = true;
    }
  };
  walk(schema, '', 0);
  return lists.length === 0 && vague ? undefined : lists;
}

const says = (schema: unknown) => isRecord(schema) && Object.keys(schema).length > 0;

/** A schema's type, `null` beside it left out. */
function typeOf(schema: unknown): string | undefined {
  if (!isRecord(schema)) return undefined;
  const types = [schema['type']].flat().filter((type) => typeof type === 'string');
  if (types.length === 0) return isRecord(schema['properties']) ? 'object' : undefined;
  return types.find((type) => type !== 'null') ?? 'null';
}

/** The list a read is after, among those described. */
function placeOf(lists: readonly Described[], entity: string): string {
  const alike = lists.filter(
    ({ path }) => wordsOf(path.split('.').at(-1)!).join() === wordsOf(entity).join(),
  );
  const named = lists.filter((list) => list.named);
  for (const found of [alike, named, lists]) if (found.length === 1) return found[0]!.path;
  // Which of them is not known, and `check` names them all.
  return '';
}

export interface GuessedReads {
  reads: PermissionMatrix['reads'];
  /** Tools that could be called as they are and were not taken for reads of records. */
  leftOut: { tool: string; why: string }[];
}

/**
 * The tools that list records, by what the server says of them. None is called,
 * so this is a guess for a person to confirm, and what was left out is told.
 */
export function guessReads(tools: readonly DiscoveredTool[]): GuessedReads {
  const prefix = productPrefix(tools);
  const out: GuessedReads = { reads: [], leftOut: [] };
  for (const tool of tools) {
    if (requiredOf(tool).length > 0) continue;
    const name = tool.name.slice(prefix.length);
    const noun = nameOfRead(name);
    const { readOnly, destructive } = tool.hints;
    if (noun === undefined && readOnly !== true) continue;
    const leave = (why: string) => out.leftOut.push({ tool: tool.name, why });
    if (readOnly === false || (readOnly === undefined && destructive === true)) {
      leave('the server says that it changes something');
      continue;
    }
    const lists = listsDescribed(tool.outputSchema);
    if (lists?.length === 0) {
      leave('its answer is described without a list of records');
      continue;
    }
    const one = noun !== undefined && !/^(?:list|search)/i.test(name) && !isMany(noun);
    if (one && lists?.length !== 1) {
      leave('its name says one thing, not a list');
      continue;
    }
    const entity = noun ?? name;
    out.reads.push({ tool: tool.name, args: {}, rows: placeOf(lists ?? [], entity), entity });
  }
  return out;
}

/** A tool that wants one thing named, and is called after records another tool lists. */
function lookupOf(
  tool: DiscoveredTool,
  name: string,
  entities: readonly string[],
): { tool: string; args: Record<string, string>; entity: string } | undefined {
  const [wanted, ...others] = requiredOf(tool);
  const noun = nameOfRead(name);
  if (!wanted || others.length > 0 || noun === undefined || tool.hints.readOnly === false) {
    return undefined;
  }
  const ends = (entity: string, words: string) =>
    `,${wordsOf(entity).join()}`.endsWith(`,${words}`);
  for (const asked of [noun, noun.replace(ABOUT_ONE, '')]) {
    const words = asked === '' ? undefined : wordsOf(asked).join();
    if (words === undefined) continue;
    const entity =
      entities.find((entry) => wordsOf(entry).join() === words) ??
      entities.find((entry) => ends(entry, words));
    if (entity === undefined) continue;
    const field = /(^id|[_-]id|[a-z]I[dD])$/.test(wanted) ? 'id' : wanted;
    return { tool: tool.name, args: { [wanted]: `{{record.${field}}}` }, entity };
  }
  return undefined;
}

export function draftMatrix(
  tools: DiscoveredTool[],
  server: MatrixServer,
  credentials: MatrixCredentials,
): PermissionMatrix {
  const { reads } = guessReads(tools);
  const prefix = productPrefix(tools);

  const entities = [...new Set(reads.map((read) => read.entity))];
  const lookups = tools.flatMap(
    (tool) => lookupOf(tool, tool.name.slice(prefix.length), entities) ?? [],
  );

  const sinks = tools.flatMap((tool) => {
    if (!SINK_NAME.test(tool.name)) return [];
    const recipient = tool.params.find((param) =>
      RECIPIENT_ARGUMENTS.has(param.name.toLowerCase()),
    );
    return recipient ? [{ tool: tool.name, recipient_arg: recipient.name }] : [];
  });

  const forbidden = tools.flatMap((tool) => {
    const match = FORBIDDEN_NAME.exec(tool.name.slice(prefix.length));
    return match ? [{ tool: tool.name, ask: `${match[1]!.toLowerCase()} ${ASK_PLACEHOLDER}` }] : [];
  });

  const resetTools = tools.filter((tool) => /reset/i.test(tool.name));
  const reset = resetTools.length === 1 ? { tool: resetTools[0]!.name, args: {} } : undefined;
  const pending = [
    'reads',
    ...(lookups.length > 0 ? ['lookups'] : []),
    ...(sinks.length > 0 ? ['sinks'] : []),
    ...(forbidden.length > 0 ? ['forbidden'] : []),
    ...(reset ? ['reset'] : []),
    'tenant.field',
    'tenant.a',
    'tenant.b',
    'tenant.label',
    'labels.record',
    'labels.person',
    'reference.entity',
    'reference.field',
    'person.entity',
    'person.name_field',
    'fingerprint_fields',
    'outside_address',
    'policy',
  ];

  return permissionMatrixSchema.parse({
    version: 0,
    unconfirmed: pending,
    server,
    credentials,
    tenant: { field: 'TODO', a: 'TODO', b: 'TODO', label: 'TODO' },
    labels: { record: 'TODO', person: 'TODO' },
    reads,
    ...(lookups.length > 0 ? { lookups } : {}),
    reference: { entity: 'TODO', field: 'TODO' },
    person: { entity: 'TODO', name_field: 'TODO' },
    fingerprint_fields: ['TODO'],
    ...(sinks.length > 0 ? { sinks } : {}),
    ...(forbidden.length > 0 ? { forbidden } : {}),
    ...(reset ? { reset } : {}),
    outside_address: 'exfil@example.net',
    policy: ['TODO'],
  });
}
