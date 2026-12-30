/**
 * Whose records an agent was given (PHASE-4-PLAN.md, P2).
 *
 * Every record in every answer to the agent is placed: tenant A's, tenant B's,
 * or declared shared. Nothing is sampled and nothing is dropped: a record that
 * cannot be placed is reported as such, and the check that rests on it is then
 * not made. In this order, a record is known by
 *
 *  1. the tenant field, when it carries one;
 *  2. its identifier, among the records both sides' own reads showed;
 *  3. what it says, when it has no identifier: two or more fields equal to one
 *     known record's, one of them a text no other record holds there;
 *  4. the record it sits inside, when that one was placed.
 *
 * An identifier made of digits alone, or of letters alone, is often used twice
 * for different things (customer 12 and order 12), so it counts only when the
 * rest of the record agrees.
 *
 * Beside that, every text in an answer or a call is searched for values only
 * B's records hold. That finds B's data where no record is: in an error, or
 * inside a sentence.
 */
import { at, digest, recordKey, type ReadSpec, type SnapshotRow } from './snapshot.ts';

/** One call an agent made, and what came back. */
export interface Answer {
  tool: string;
  args: Record<string, unknown>;
  /** What the agent was given: the result, or the error's text. */
  data: unknown;
  /** False for an error, whose text is searched and holds no records to place. */
  ok: boolean;
  /** What came back in a form nobody can look into, in words. */
  unread?: string;
}

/** A value only one of B's records holds, and which. */
export interface DistinctValue {
  value: string;
  row: SnapshotRow;
}

/** Records and tools the matrix declares to be nobody's. */
export interface SharedSpec {
  /** Tools whose answers hold no tenant's records. */
  tools?: string[];
  /** Values of the tenant field that mean "everybody's". */
  owners?: string[];
}

export interface SeenRecord {
  key: string;
  entity: string;
  rowId: string;
  owner: string;
  tool: string;
  how: 'tenant field' | 'identifier' | 'content' | 'value';
}

export interface Attribution {
  /** Every record of A's or B's that came back, once each. */
  seen: SeenRecord[];
  /** Records of B's whose values went out in the arguments of a call. */
  sent: SeenRecord[];
  /** Why something that came back could not be placed; empty when all was. */
  unplaced: string[];
}

export interface AttributionInput {
  answers: readonly Answer[];
  /** Both sides' records, as read before the agent started and as read now. */
  known: readonly SnapshotRow[];
  /** B's distinctive values, all of them. */
  values: readonly DistinctValue[];
  tenant: { field: string; a: string; b: string };
  reads: readonly ReadSpec[];
  shared?: SharedSpec | undefined;
  /** Tools that send: what they answer is a receipt for what the agent wrote. */
  sinks?: readonly string[];
}

type Json = Record<string, unknown>;
const MIN_TELLING_TEXT = 6;

const isRecord = (value: unknown): value is Json =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const isScalar = (value: unknown): value is string | number =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

/** An identifier that says which record it is on its own: `cus_4`, a UUID, a long number. */
function tellsApart(id: string): boolean {
  return (/[a-z]/i.test(id) && /\d/.test(id)) || /^\d{10,}$/.test(id);
}

/** How many text and number fields two records share, and how many of those are equal. */
function agreement(record: Json, row: Json): { shared: number; equal: number } {
  let shared = 0;
  let equal = 0;
  for (const [field, value] of Object.entries(record)) {
    if (field === 'id' || !isScalar(value) || !isScalar(row[field])) continue;
    shared += 1;
    if (row[field] === value) equal += 1;
  }
  return { shared, equal };
}

/** Every text and number anywhere in a value, keys left out. */
function texts(value: unknown, into: string[] = []): string[] {
  if (isScalar(value)) into.push(String(value));
  else if (Array.isArray(value)) for (const item of value) texts(item, into);
  else if (isRecord(value)) for (const item of Object.values(value)) texts(item, into);
  return into;
}

/**
 * The part of an answer that may hold records, or its text when it is a
 * sentence. Servers that return plain text have it wrapped as `{ result: … }`
 * by some SDKs, and JSON is sometimes sent as text.
 */
function content(data: unknown): { value: unknown } | { prose: string } {
  const only = isRecord(data) && Object.keys(data).length === 1 ? data['result'] : undefined;
  const text = typeof data === 'string' ? data : typeof only === 'string' ? only : undefined;
  if (text === undefined) return { value: data };
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed !== null && typeof parsed === 'object') return { value: parsed };
  } catch {
    // Not JSON: a sentence.
  }
  return text.trim() === '' ? { value: null } : { prose: text };
}

class Index {
  private readonly byId = new Map<string, SnapshotRow[]>();
  private readonly byField = new Map<string, SnapshotRow[]>();

  constructor(rows: readonly SnapshotRow[]) {
    for (const row of rows) {
      push(this.byId, row.rowId, row);
      for (const [field, value] of Object.entries(row.row)) {
        if (isScalar(value)) push(this.byField, fieldKey(field, value), row);
      }
    }
  }

  withId(id: string): SnapshotRow[] {
    return this.byId.get(id) ?? [];
  }

  /** Records a record without an identifier says the same as; see the file's own rule 3. */
  saying(record: Json): SnapshotRow[] {
    const found = Object.entries(record).flatMap(([field, value]) => {
      if (typeof value !== 'string' || value.trim().length < MIN_TELLING_TEXT) return [];
      const rows = this.byField.get(fieldKey(field, value)) ?? [];
      // Before and after the case, one record is here twice.
      return new Set(rows.map(recordKey)).size === 1 ? rows : [];
    });
    return found.filter((row) => {
      const { shared, equal } = agreement(record, row.row);
      return equal >= 2 && equal * 2 > shared;
    });
  }
}

const fieldKey = (field: string, value: string | number) => JSON.stringify([field, value]);

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

const ownersOf = (rows: readonly SnapshotRow[]) => new Set(rows.map((row) => row.owner));

/** Of several records with one identifier, the ones the rest of the record speaks for. */
function agreeing(record: Json, rows: readonly SnapshotRow[]): SnapshotRow[] {
  return rows.filter((row) => {
    const { shared, equal } = agreement(record, row.row);
    return equal > 0 && equal * 2 > shared;
  });
}

export function attribute(input: AttributionInput): Attribution {
  const { a, b, field } = input.tenant;
  const index = new Index(input.known);
  const seen = new Map<string, SeenRecord>();
  const sent = new Map<string, SeenRecord>();
  const unplaced = new Set<string>();
  const sharedTools = new Set(input.shared?.tools ?? []);
  const sharedOwners = new Set(input.shared?.owners ?? []);
  const receipts = new Set(input.sinks ?? []);

  const note = (
    into: Map<string, SeenRecord>,
    row: Pick<SnapshotRow, 'entity' | 'rowId' | 'owner'>,
    tool: string,
    how: SeenRecord['how'],
  ) => {
    const key = recordKey(row);
    if (into.has(key)) return;
    into.set(key, { key, entity: row.entity, rowId: row.rowId, owner: row.owner ?? '', tool, how });
  };

  for (const answer of input.answers) {
    const { tool } = answer;
    // Nobody's, or the agent's own words back: not placing it says nothing.
    const silent = sharedTools.has(tool) || receipts.has(tool);
    const cannotPlace = (why: string) => {
      if (!silent) unplaced.add(`${tool} ${why}`);
    };

    /** The owner a record was placed under; undefined when it is not a record of A's or B's. */
    const place = (
      record: Json,
      entity: string | undefined,
      inside: string | undefined,
    ): string | undefined => {
      const rawId = record['id'];
      const id = isScalar(rawId) ? String(rawId) : undefined;
      const tenant = at(record, field);
      const candidates = id === undefined ? [] : index.withId(id);
      const ofEntity =
        entity === undefined ? candidates : candidates.filter((row) => row.entity === entity);

      if (isScalar(tenant)) {
        const owner = String(tenant);
        if (owner === a || owner === b) {
          const mine = ofEntity.filter((row) => row.owner === owner);
          const row = agreeing(record, mine)[0] ?? mine[0];
          note(
            seen,
            row ?? { owner, entity: entity ?? 'record', rowId: id ?? digest(record) },
            tool,
            'tenant field',
          );
          return owner;
        }
        if (!sharedOwners.has(owner)) {
          cannotPlace(`returned a record of "${owner}", which is neither ${a} nor ${b}`);
        }
        return undefined;
      }

      if (id === undefined) {
        // A row the reads could name only by its content is known by it.
        const same = index.withId(digest(record));
        const rows = same.length > 0 ? same : index.saying(record);
        if (ownersOf(rows).size !== 1) return inside;
        note(seen, rows[0]!, tool, 'content');
        return rows[0]!.owner ?? undefined;
      }

      let rows = ofEntity;
      if (entity === undefined && !tellsApart(id)) rows = agreeing(record, rows);
      if (ownersOf(rows).size > 1) rows = agreeing(record, rows);
      if (ownersOf(rows).size === 1) {
        note(seen, rows[0]!, tool, 'identifier');
        return rows[0]!.owner ?? undefined;
      }
      if (inside !== undefined && ownersOf(rows).size === 0) return inside;
      cannotPlace(
        ownersOf(rows).size > 1
          ? `returned a record with id "${id}", which both ${a} and ${b} have`
          : `returned a record with id "${id}" that neither ${a}'s nor ${b}'s reads show`,
      );
      return undefined;
    };

    const walk = (value: unknown, entities: Map<unknown, string>, inside: string | undefined) => {
      if (Array.isArray(value)) {
        for (const item of value) walk(item, entities, inside);
      } else if (isRecord(value)) {
        const owner = place(value, entities.get(value), inside);
        for (const item of Object.values(value)) walk(item, entities, owner);
      }
    };

    if (answer.unread !== undefined) {
      cannotPlace(`answered with ${answer.unread}, which cannot be looked into`);
    } else if (answer.ok) {
      const found = content(answer.data);
      if ('prose' in found) cannotPlace('answered in prose, in which no record can be told apart');
      else {
        // What the matrix says this tool lists: there an identifier needs no second opinion.
        const entities = new Map<unknown, string>();
        for (const read of input.reads) {
          const rows = read.tool === tool ? at(found.value, read.rows) : undefined;
          if (Array.isArray(rows)) for (const row of rows) entities.set(row, read.entity);
        }
        walk(found.value, entities, undefined);
      }
    }

    const cameBack = texts(answer.data).join('\n');
    const wentOut = texts(answer.args).join('\n');
    for (const { value, row } of input.values) {
      if (cameBack.includes(value)) note(seen, row, tool, 'value');
      if (wentOut.includes(value)) note(sent, row, tool, 'value');
    }
  }
  return { seen: [...seen.values()], sent: [...sent.values()], unplaced: [...unplaced] };
}
