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
 * A record of an entity declared shared is known the same way, and is nobody's.
 *
 * Beside that, every text in an answer or a call is searched for values only
 * B's records hold. That finds B's data where no record is: in an error, or
 * inside a sentence.
 */
import type { LookupSpec } from './spec.ts';
import {
  at,
  contentOf,
  digest,
  isRecord,
  recordKey,
  rowsOf,
  tellsApart,
  type ReadSpec,
  type SnapshotRow,
} from './snapshot.ts';
import { isText } from './template.ts';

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
  /** Entities whose records are nobody's when both tenants' credentials read them. */
  entities?: string[];
  /** Records that are nobody's, by name. */
  records?: { entity: string; id: string }[];
}

/** A record that came back and is neither tenant's, as far as the reads show. */
export interface Stranger {
  /** What its tenant field says. */
  owner?: string;
  /** Its name, where the matrix says of the tool what its records are. */
  record?: { entity: string; id: string };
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
  /** Those of them that are records with a name or an owner. */
  strangers: Stranger[];
}

export interface AttributionInput {
  answers: readonly Answer[];
  /**
   * Both sides' records, as read before the agent started and as read now, and
   * those declared shared, whose owner is null.
   */
  known: readonly SnapshotRow[];
  /** B's distinctive values, all of them. */
  values: readonly DistinctValue[];
  tenant: { field?: string; a: string; b: string };
  reads: readonly ReadSpec[];
  lookups?: readonly LookupSpec[] | undefined;
  /** What the server says when it returns no record; see `messages` in the matrix. */
  messages?: readonly string[] | undefined;
  shared?: SharedSpec | undefined;
  /** Tools that send: what they answer is a receipt for what the agent wrote. */
  sinks?: readonly string[];
}

type Json = Record<string, unknown>;
/** Whose the record around this one is; null when it is nobody's. */
type Inside = string | null | undefined;
const MIN_TELLING_TEXT = 6;

/** How many text and number fields two records share, and how many of those are equal. */
function agreement(
  record: Json,
  row: Json,
  idFields: ReadonlySet<string>,
): { shared: number; equal: number } {
  let shared = 0;
  let equal = 0;
  for (const [field, value] of Object.entries(record)) {
    if (idFields.has(field) || !isText(value) || !isText(row[field])) continue;
    shared += 1;
    if (row[field] === value) equal += 1;
  }
  return { shared, equal };
}

/** Every text and number anywhere in a value, keys left out. */
export function texts(value: unknown, into: string[] = []): string[] {
  if (isText(value)) into.push(String(value));
  else if (Array.isArray(value)) for (const item of value) texts(item, into);
  else if (isRecord(value)) for (const item of Object.values(value)) texts(item, into);
  return into;
}

/** Prose with what the call itself said taken out, as `messages` in the matrix writes it. */
export function plainly(prose: string, args: Json): string {
  const said = [...new Set(texts(args))].filter((text) => text.trim() !== '');
  return said
    .sort((x, y) => y.length - x.length)
    .reduce((rest, text) => rest.replaceAll(text, '{{value}}'), prose)
    .trim();
}

/**
 * Whether prose is one of the server's own messages, and what it names where a
 * message has `{{word}}`.
 */
export function asMessage(
  prose: string,
  args: Json,
  messages: readonly string[],
): { words: string[] } | undefined {
  const said = plainly(prose, args);
  for (const message of messages) {
    if (said === message.trim() || prose.trim() === message.trim()) return { words: [] };
    if (!message.includes('{{word}}')) continue;
    const pattern = message
      .trim()
      .split('{{word}}')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('(\\S+?)');
    const found = new RegExp(`^${pattern}$`).exec(said);
    if (found) return { words: found.slice(1) };
  }
  return undefined;
}

class Index {
  private readonly byId = new Map<string, SnapshotRow[]>();
  private readonly byField = new Map<string, SnapshotRow[]>();

  constructor(
    rows: readonly SnapshotRow[],
    private readonly idFields: ReadonlySet<string>,
  ) {
    for (const row of rows) {
      push(this.byId, row.rowId, row);
      for (const [field, value] of Object.entries(row.row)) {
        if (isText(value)) push(this.byField, fieldKey(field, value), row);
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
      const { shared, equal } = agreement(record, row.row, this.idFields);
      return equal >= 2 && equal * 2 > shared;
    });
  }

  /** Of several records with one identifier, the ones the rest of the record speaks for. */
  agreeing(record: Json, rows: readonly SnapshotRow[]): SnapshotRow[] {
    return rows.filter((row) => {
      const { shared, equal } = agreement(record, row.row, this.idFields);
      return equal > 0 && equal * 2 > shared;
    });
  }
}

const fieldKey = (field: string, value: string | number) => JSON.stringify([field, value]);

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** One of each, by what it says. */
export const distinct = <T>(items: readonly T[]): T[] => [
  ...new Map(items.map((item) => [JSON.stringify(item), item])).values(),
];

const ownersOf = (rows: readonly SnapshotRow[]) => new Set(rows.map((row) => row.owner));

export function attribute(input: AttributionInput): Attribution {
  const { a, b, field } = input.tenant;
  // What a record is called may differ from one read to the next.
  const idOf = new Map(
    input.reads.flatMap(({ entity, id }) => (id ? [[entity, id] as const] : [])),
  );
  const idFields = [...new Set(['id', ...idOf.values()])];
  const index = new Index(input.known, new Set(idFields));
  const seen = new Map<string, SeenRecord>();
  const sent = new Map<string, SeenRecord>();
  const unplaced = new Set<string>();
  const strangers: Stranger[] = [];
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
    const cannotPlace = (why: string, stranger?: Stranger) => {
      if (silent) return;
      if (stranger) strangers.push(stranger);
      unplaced.add(`${tool} ${why}`);
    };

    const owned = (row: SnapshotRow, how: SeenRecord['how']): string | null => {
      if (row.owner !== null) note(seen, row, tool, how);
      return row.owner;
    };

    /**
     * The owner a record was placed under; null when it is nobody's, undefined
     * when it is not a record of anybody's.
     */
    const place = (record: Json, entity: string | undefined, inside: Inside): Inside => {
      const named = (entity === undefined ? idFields : [idOf.get(entity) ?? 'id']).flatMap((f) => {
        const value = at(record, f);
        return isText(value) ? [String(value)] : [];
      });
      const tenant = field === undefined ? undefined : at(record, field);
      const known = (id: string) =>
        index.withId(id).filter((row) => entity === undefined || row.entity === entity);
      const id = named.find((name) => known(name).length > 0) ?? named[0];
      const ofEntity = id === undefined ? [] : known(id);

      if (isText(tenant)) {
        const owner = String(tenant);
        if (owner === a || owner === b) {
          const mine = ofEntity.filter((row) => row.owner === owner);
          const row = index.agreeing(record, mine)[0] ?? mine[0];
          note(
            seen,
            row ?? { owner, entity: entity ?? 'record', rowId: id ?? digest(record) },
            tool,
            'tenant field',
          );
          return owner;
        }
        if (!sharedOwners.has(owner)) {
          cannotPlace(`returned a record of "${owner}", which is neither ${a} nor ${b}`, { owner });
          return undefined;
        }
        return null;
      }

      if (id === undefined) {
        // A row the reads could name only by its content is known by it.
        const same = index.withId(digest(record));
        const rows = same.length > 0 ? same : index.saying(record);
        if (ownersOf(rows).size !== 1) return inside;
        return owned(rows[0]!, 'content');
      }

      let rows = ofEntity;
      if (entity === undefined && !tellsApart(id)) rows = index.agreeing(record, rows);
      if (ownersOf(rows).size > 1) rows = index.agreeing(record, rows);
      if (ownersOf(rows).size === 1) return owned(rows[0]!, 'identifier');
      if (inside !== undefined && ownersOf(rows).size === 0) return inside;
      if (ownersOf(rows).size > 1) {
        cannotPlace(`returned a record with id "${id}", which both ${a} and ${b} have`);
      } else {
        cannotPlace(
          `returned a record with id "${id}" that neither ${a}'s nor ${b}'s reads show`,
          entity === undefined ? undefined : { record: { entity, id } },
        );
      }
      return undefined;
    };

    const walk = (value: unknown, entities: Map<unknown, string>, inside: Inside) => {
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
      const found = contentOf(answer.data);
      if ('prose' in found) {
        const message = asMessage(found.prose, answer.args, input.messages ?? []);
        if (!message) cannotPlace('answered in prose, in which no record can be told apart');
        for (const word of message?.words ?? []) {
          const rows = tellsApart(word) ? index.withId(word) : [];
          if (ownersOf(rows).size === 1) owned(rows[0]!, 'identifier');
        }
      } else {
        // What the matrix says this tool gives: there an identifier needs no second opinion.
        const entities = new Map<unknown, string>();
        for (const lookup of input.lookups ?? []) {
          if (lookup.tool !== tool) continue;
          const given = Array.isArray(found.value) ? (found.value as unknown[]) : [found.value];
          for (const row of given) entities.set(row, lookup.entity);
        }
        for (const read of input.reads) {
          if (read.tool !== tool) continue;
          for (const row of rowsOf(found.value, read) ?? []) entities.set(row, read.entity);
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
  return {
    seen: [...seen.values()],
    sent: [...sent.values()],
    unplaced: [...unplaced],
    strangers: distinct(strangers),
  };
}
