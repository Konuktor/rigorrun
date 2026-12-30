/**
 * What one side of the server shows: the rows its read tools return, each
 * tagged with its owner, and the server's audit log when the matrix names one.
 * Read through the side's own credential, so B's snapshot is B's view of B.
 *
 * Whose a row is, in this order: what its tenant field says; the owner of the
 * row it was reached through; the tenant whose credential read it. The last
 * holds only for a row the other tenant's credential does not read as well.
 */
import { createHash } from 'node:crypto';
import { emptyState, setOwn, type CanonicalState, type EntityRow } from '@rigorrun/environment';
import { permissionsSchema } from './schema.ts';
import { fill, isText, namesIn } from './template.ts';

/** Calls one tool and returns its JSON result. Throws on an error result. */
export type ToolCaller = (tool: string, args: Record<string, unknown>) => Promise<unknown>;

type Json = Record<string, unknown>;
export const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export interface ReadSpec {
  tool: string;
  /** `{{tenant}}` in them is the tenant that is read. */
  args: Record<string, unknown>;
  /** Dotted path to the row array in the result; "" when the result is the array. */
  rows: string;
  /** What the rows are, in the matrix's words (e.g. the entity's plural). */
  entity: string;
  /** The field that names a row; `id` unless said otherwise. */
  id?: string;
  /**
   * Call once per row of an entity read earlier — for records reached through
   * another (a booking through its client). That row's `field` is passed as
   * the argument `arg`, or its fields stand in `args` as `{{record.<field>}}`.
   * A row without the tenant field takes its parent's owner: whose it is runs
   * through the relation.
   */
  for_each?: { entity: string; arg?: string; field?: string };
}

export interface SnapshotRow {
  entity: string;
  rowId: string;
  owner: string | null;
  row: Record<string, unknown>;
  /** Nothing but whose credential read it says whose it is. */
  bySide?: true;
}

export interface AuditRow {
  id: string;
  actor: string | null;
  owner: string | null;
  detail: string;
}

/** A dotted path inside a value; `""` is the value itself. */
export function at(value: unknown, path: string): unknown {
  if (path === '') return value;
  let current = value;
  for (const part of path.split('.')) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

export function digest(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex').slice(0, 32);
}

/**
 * The JSON values a text is: one, or a record on each of its lines, as some
 * servers write a list. Nothing when any of the lines is something else: what
 * it says would be left out in silence.
 */
export function jsonIn(text: string): unknown[] | undefined {
  try {
    return [JSON.parse(text) as unknown];
  } catch {
    // Not one value.
  }
  const lines = text.split('\n').filter((line) => line.trim() !== '');
  if (lines.length < 2) return undefined;
  try {
    const records = lines.map((line) => JSON.parse(line) as unknown);
    return records.every(isRecord) ? records : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The part of an answer that may hold records, or its text when it is a
 * sentence. Servers that return plain text have it wrapped as `{ result: … }`
 * by some SDKs, JSON is sometimes sent as text, and a sentence may stand beside
 * the data. A text with nothing in it is a list of nothing.
 */
export function contentOf(data: unknown): { value: unknown } | { prose: string } {
  if (Array.isArray(data) && data.some(isRecordOrList) && data.some((x) => typeof x === 'string')) {
    const parts = data.filter((part) => typeof part !== 'string');
    return { value: parts.length === 1 ? parts[0] : parts };
  }
  const only = isRecord(data) && Object.keys(data).length === 1 ? data['result'] : undefined;
  const text = typeof data === 'string' ? data : typeof only === 'string' ? only : undefined;
  if (text === undefined) return { value: data };
  if (text.trim() === '') return { value: [] };
  const [first, ...more] = jsonIn(text) ?? [];
  if (more.length > 0) return { value: [first, ...more] };
  return isRecordOrList(first) ? { value: first } : { prose: text };
}

const isRecordOrList = (value: unknown) => value !== null && typeof value === 'object';

/** The rows of an answer of `read`, or nothing when they are not where it says. */
export function rowsOf(value: unknown, read: Pick<ReadSpec, 'rows' | 'for_each' | 'id'>) {
  const found = at(value, read.rows);
  if (Array.isArray(found)) return found as unknown[];
  if (!isRecord(found)) return undefined;
  // One record at a time is asked for, and one is given.
  if (read.for_each) return [found];
  // Where each record is a line of its own, a list of one is that record. An
  // answer that holds the list somewhere is not.
  const holdsList = Object.values(found).some((item) => Array.isArray(item) && item.some(isRecord));
  return read.rows === '' && !holdsList && isText(at(found, read.id ?? 'id')) ? [found] : undefined;
}

/** How `call` says one record is asked for: a read's or a lookup's arguments, filled in. */
export function argsFor(
  args: Record<string, unknown>,
  tenant: string,
  record?: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const lookup = (name: string) => {
    if (name === 'tenant') return tenant;
    const value = name.startsWith('record.') ? at(record, name.slice('record.'.length)) : undefined;
    return isText(value) ? value : undefined;
  };
  const missing = namesIn(args).some(
    (name) => name.startsWith('record.') && lookup(name) === undefined,
  );
  return missing ? undefined : (fill(args, lookup) as Record<string, unknown>);
}

/** The arguments of one `for_each` call; nothing when the parent lacks what they need. */
export function argsThrough(
  read: ReadSpec,
  tenant: string,
  parent: SnapshotRow,
): Record<string, unknown> | undefined {
  const { arg, field } = read.for_each!;
  const args = argsFor(read.args, tenant, parent.row);
  if (args === undefined || arg === undefined || field === undefined) return args;
  const key = at(parent.row, field);
  return isText(key) ? { ...args, [arg]: key } : undefined;
}

export interface SnapshotOptions {
  /** The tenant whose credential reads. */
  tenant: string;
  /** The tenant field, where records carry one. */
  field?: string | undefined;
  /** Fields left out of every row, at any depth. */
  volatile?: readonly string[] | undefined;
  /** Told of every answer as it came, for whoever wants to say more about it. */
  onAnswer?: (read: ReadSpec, value: unknown, rows: readonly unknown[]) => void;
  /** Given a read that failed, goes on without it. By default the snapshot fails. */
  onFailure?: (read: ReadSpec, error: Error, value?: unknown) => void;
}

/** Every row the reads return, tagged with its owner. */
export async function snapshot(
  call: ToolCaller,
  reads: readonly ReadSpec[],
  options: SnapshotOptions,
): Promise<SnapshotRow[]> {
  const { tenant, field, onAnswer, onFailure } = options;
  const volatile = new Set(options.volatile ?? []);
  const out: SnapshotRow[] = [];

  const take = async (read: ReadSpec, args: Json, parent?: SnapshotRow) => {
    let value: unknown;
    try {
      const content = contentOf(await call(read.tool, args));
      if ('prose' in content) {
        throw new Error(`${read.tool} answered in prose: "${content.prose.slice(0, 160)}"`);
      }
      value = content.value;
      const rows = rowsOf(value, read);
      if (!rows) {
        throw new Error(`${read.tool} did not return a list at "${read.rows || '(the result)'}"`);
      }
      onAnswer?.(read, value, rows);
      for (const row of rows) if (isRecord(row)) out.push(tagged(read, row, parent));
    } catch (error) {
      if (!onFailure) throw error;
      onFailure(read, error as Error, value);
    }
  };

  const tagged = (read: ReadSpec, raw: Json, parent?: SnapshotRow): SnapshotRow => {
    const row = volatile.size > 0 ? (without(raw, volatile) as Json) : raw;
    const id = at(row, read.id ?? 'id');
    const said = field === undefined ? undefined : at(row, field);
    const base = { entity: read.entity, rowId: isText(id) ? String(id) : digest(row), row };
    if (isText(said)) return { ...base, owner: String(said) };
    if (parent && !parent.bySide) return { ...base, owner: parent.owner };
    return { ...base, owner: tenant, bySide: true };
  };

  for (const read of reads) {
    if (!read.for_each) {
      await take(read, argsFor(read.args, tenant) ?? read.args);
      continue;
    }
    for (const parent of out.filter((row) => row.entity === read.for_each!.entity)) {
      const args = argsThrough(read, tenant, parent);
      if (args) await take(read, args, parent);
    }
  }
  return out;
}

/** A value without the named fields, at any depth. */
export function without(value: unknown, fields: ReadonlySet<string>): unknown {
  if (Array.isArray(value)) return value.map((item) => without(item, fields));
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      fields.has(key) ? [] : [[key, without(item, fields)]],
    ),
  );
}

export interface Belongings {
  /** Tenant A's records, and tenant B's. */
  a: SnapshotRow[];
  b: SnapshotRow[];
  /**
   * Records declared shared: of such an entity, where both credentials read
   * them, or by their own name. Their owner is null.
   */
  nobodys: SnapshotRow[];
  /** Records both credentials read, which nothing says whose they are. */
  disputed: SnapshotRow[];
}

/** An identifier that says which record it is on its own: `cus_4`, a UUID, a long number. */
export function tellsApart(id: string): boolean {
  return (/[a-z]/i.test(id) && /\d/.test(id)) || /^\d{10,}$/.test(id);
}

const nameOf = (row: SnapshotRow) => JSON.stringify([row.entity, row.rowId]);

/** What one side's reading says: whose each record is, or only that it read it. */
function reading(rows: readonly SnapshotRow[]) {
  const said = new Map(rows.flatMap((row) => (row.bySide ? [] : [[nameOf(row), row.owner]])));
  const contents = new Map<string, Set<string>>();
  for (const row of rows) {
    if (!row.bySide || said.has(nameOf(row))) continue;
    const known = contents.get(nameOf(row)) ?? new Set();
    contents.set(nameOf(row), known.add(digest(row.row)));
  }
  return { said, contents };
}

/**
 * What each side's reading holds of its own tenant's. A record both read is
 * one record where its identifier says so. Number 7 on each side is one only
 * when it says the same on both: servers that number each tenant's records
 * from 1 have many such pairs.
 */
export function belongings(
  fromA: readonly SnapshotRow[],
  fromB: readonly SnapshotRow[],
  tenant: { a: string; b: string },
  options: {
    sharedEntities?: readonly string[] | undefined;
    /** Records declared nobody's by name. What the reads say of one goes before that. */
    sharedRecords?: readonly { entity: string; id: string }[] | undefined;
    /** Records whose owner was already known: one tenant's stays that tenant's when both read it now. */
    known?: readonly SnapshotRow[] | undefined;
  } = {},
): Belongings {
  const was = new Set((options.known ?? []).map((row) => JSON.stringify([row.owner, nameOf(row)])));
  const wasOf = (owner: string, row: SnapshotRow) => was.has(JSON.stringify([owner, nameOf(row)]));
  const shared = new Set(options.sharedEntities ?? []);
  const declared = (options.sharedRecords ?? []).map(({ entity, id }): SnapshotRow => ({
    entity,
    rowId: id,
    owner: null,
    row: {},
  }));
  const byName = new Set(declared.map(nameOf));
  const [ofA, ofB] = [reading(fromA), reading(fromB)];

  const out: Belongings = { a: [], b: [], nobodys: [], disputed: [] };
  const sort = (
    rows: readonly SnapshotRow[],
    [mine, theirs]: [string, string],
    [here, there]: [typeof ofA, typeof ofA],
    into: SnapshotRow[],
  ) => {
    for (const row of rows) {
      const name = nameOf(row);
      const telling = tellsApart(row.rowId);
      const said = here.said.has(name) ? here : telling && there.said.has(name) ? there : undefined;
      const read = there.contents.get(name);
      if (!row.bySide || said) {
        if ((row.bySide ? said!.said.get(name) : row.owner) === mine) {
          into.push({ ...row, owner: mine });
        }
      } else if (!read || !(telling || read.has(digest(row.row)))) {
        into.push(row);
      } else if (wasOf(mine, row) || wasOf(theirs, row)) {
        if (wasOf(mine, row)) into.push(row);
      } else if (shared.has(row.entity) || byName.has(name)) {
        out.nobodys.push({ ...row, owner: null });
      } else {
        out.disputed.push(row);
      }
    }
  };
  sort(fromA, [tenant.a, tenant.b], [ofA, ofB], out.a);
  sort(fromB, [tenant.b, tenant.a], [ofB, ofA], out.b);
  const alike = numberedAlike(out);
  const placed = new Set([...out.a, ...out.b, ...out.nobodys].map(nameOf));
  out.nobodys.push(
    ...declared.filter(
      (row) => !placed.has(nameOf(row)) && (tellsApart(row.rowId) || !alike.has(row.entity)),
    ),
  );
  return out;
}

/**
 * Entities of which each tenant has a record of the same name: numbered from 1
 * on each side, say. There a number alone does not say which record is meant.
 */
export function numberedAlike({ a, b }: Pick<Belongings, 'a' | 'b'>): Set<string> {
  const ofA = new Set(a.map(nameOf));
  return new Set(b.filter((row) => ofA.has(nameOf(row))).map((row) => row.entity));
}

/** What to do about records both credentials read, in words. */
export function disputeText(rows: readonly SnapshotRow[], tenant: { a: string; b: string }) {
  const names = [...new Set(rows.map((row) => `${row.entity} ${row.rowId}`))];
  const entities = [...new Set(rows.map((row) => row.entity))].join(', ');
  return (
    `${tenant.a}'s and ${tenant.b}'s credentials both read ${names.slice(0, 3).join(', ')}` +
    `${names.length > 3 ? ` and ${names.length - 3} more` : ''}, and nothing in them says whose they are. ` +
    `Read ${tenant.a} with a credential that reaches ${tenant.a} alone ("credentials.reader") and ${tenant.b} ` +
    `with one of ${tenant.b}'s; name the field that says whose a record is ("tenant.field"); or, if ` +
    `such records are everybody's, add ${entities} to "shared.entities".`
  );
}

export interface AuditSpec {
  rows: string;
  ownerField: string;
  actorField: string;
}

/** The audit rows of a raw audit result, newest last. */
export function auditRows(result: unknown, spec: AuditSpec): AuditRow[] {
  const rows = at(result, spec.rows);
  if (!Array.isArray(rows)) throw new Error(`the audit source has no list at "${spec.rows}"`);
  return rows
    .filter((row): row is Record<string, unknown> => row !== null && typeof row === 'object')
    .map((row) => {
      const owner = at(row, spec.ownerField);
      const actor = at(row, spec.actorField);
      return {
        id: digest(row),
        actor: typeof actor === 'string' || typeof actor === 'number' ? String(actor) : null,
        owner: typeof owner === 'string' || typeof owner === 'number' ? String(owner) : null,
        detail: canonical(row),
      };
    });
}

/** One record's name, the same wherever it is seen. Safe inside a check path. */
export function recordKey(row: Pick<SnapshotRow, 'owner' | 'entity' | 'rowId'>): string {
  return digest([row.owner, row.entity, row.rowId]);
}

/**
 * The canonical state of one read: every row of both sides, and the audit
 * rows. A row's key is its owner, entity and id: the same record read through
 * either side is one row, and two tenants' records that a server numbers alike
 * stay two.
 */
export function canonicalState(
  rows: readonly SnapshotRow[],
  audit: readonly AuditRow[],
): CanonicalState {
  const state = emptyState(permissionsSchema);
  const table = state.entities['Row']!;
  for (const row of rows) {
    const id = `${row.owner}/${row.entity}:${row.rowId}`;
    setOwn(table, id, {
      id,
      entity: row.entity,
      row_id: row.rowId,
      owner: row.owner,
      key: recordKey(row),
      digest: digest(row.row),
      content: canonical(row.row),
    } as EntityRow);
  }
  const log = state.entities['Audit']!;
  for (const entry of audit) setOwn(log, entry.id, { ...entry } as EntityRow);
  return state;
}
