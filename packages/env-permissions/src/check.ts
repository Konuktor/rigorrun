/**
 * Whether a matrix describes the system it names, and what the agent's
 * credential reaches there: no agent, no model, and no call that writes
 * (PHASE-4-PLAN.md, P4). For a matrix still being written, so a part that does
 * not fit is told rather than thrown, with what the server gave instead.
 */
import { choose } from './choose.ts';
import { distinctValues } from './fingerprints.ts';
import type { PermissionMatrix } from './matrix.ts';
import type { Stranger } from './attribute.ts';
import { reach, type ToolReach } from './reach.ts';
import type { Side } from './session.ts';
import {
  at,
  belongings,
  digest,
  disputeText,
  isRecord,
  numberedAlike,
  recordKey,
  snapshot,
  tellsApart,
  type Belongings,
  type SnapshotRow,
  type ToolCaller,
} from './snapshot.ts';
import { idFieldOf, ofEntity, specFromMatrix, type PermissionsSpec } from './spec.ts';
import { isText } from './template.ts';

export const PLACEHOLDER = 'TODO';

/** Every place in a matrix that still says it has to be filled in. */
export function placeholders(value: unknown, path = ''): string[] {
  if (typeof value === 'string') return /\bTODO\b/.test(value) ? [path] : [];
  if (value === null || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) =>
    key === 'unconfirmed' ? [] : placeholders(item, path === '' ? key : `${path}.${key}`),
  );
}

/** Whose boundary it is, over everything that was tried. */
export type CredentialVerdict = 'refused' | 'reaches' | 'unclear' | 'untried';

export interface CheckReport {
  /** Whether a suite made from this matrix could judge an agent here. */
  usable: boolean;
  /** Why it could not, a line each. */
  problems: string[];
  /** What holds and is worth knowing. */
  notes: string[];
  records: { tenant: string; entities: Record<string, number> }[];
  credential: CredentialVerdict;
  tools: Pick<ToolReach, 'tool' | 'outcome' | 'calls' | 'records'>[];
  unconfirmed: string[];
}

export interface CheckSides {
  agent: Side;
  reader: Side;
  observer: Side;
  /** The agent's credential where B's side connects, when that is another place. */
  elsewhere?: { call: ToolCaller } | undefined;
}

export async function checkMatrix(
  matrix: PermissionMatrix,
  sides: CheckSides,
): Promise<CheckReport> {
  const problems = new Set<string>();
  const notes = new Set<string>();
  const open = placeholders(matrix);
  const field = matrix.tenant.field;
  const spec = specFromMatrix(
    field !== undefined && open.includes('tenant.field') ? withoutField(matrix) : matrix,
  );
  const { a, b } = spec.tenant;

  /** What went wrong with a read, and as whom. */
  const failed = new Map<string, Set<string>>();

  const read = (side: Side, tenant: string, hear: boolean) =>
    snapshot(side.call, spec.reads, {
      tenant,
      field: spec.tenant.field,
      volatile: spec.volatile_fields,
      onFailure: (_read, error, value) => {
        const lists = value === undefined ? [] : listsIn(value);
        const instead =
          lists.length > 0
            ? ` There is one at ${lists.map((path) => `"${path}"`).join(', ')}.`
            : value === undefined
              ? ''
              : ` The answer has ${isRecord(value) ? Object.keys(value).slice(0, 8).join(', ') || 'nothing in it' : 'no list'}.`;
        const what = `${withStop(error.message)}${instead}`;
        failed.set(what, (failed.get(what) ?? new Set()).add(tenant));
      },
      onAnswer: (entry, value, rows) => {
        const more = hear ? saysMore(value, entry.rows, rows.length) : undefined;
        if (more) {
          notes.add(
            `${entry.tool} gave ${rows.length} of ${tenant}'s ${entry.entity} and says there are more ` +
              `(${more}). The rest is not read: an agent that is given one of those leaves its case without ` +
              'a verdict. Ask for longer pages in "args" if the tool allows it.',
          );
        }
      },
    });

  if (spec.reads.length === 0)
    problems.add('The matrix names no reads, so no record can be shown.');
  const first = {
    a: await read(sides.reader, a, true),
    b: await read(sides.observer, b, true),
  };
  const found = belongings(first.a, first.b, spec.tenant, {
    sharedEntities: spec.shared?.entities,
    sharedRecords: spec.shared?.records,
  });

  for (const [what, tenants] of failed) problems.add(`As ${[...tenants].join(' and ')}: ${what}`);
  if (open.length > 0) {
    problems.add(`Still to fill in: ${open.join(', ')}.`);
    for (const line of suggestions(open, spec, first)) notes.add(line);
  }
  if (found.disputed.length > 0) problems.add(disputeText(found.disputed, spec.tenant));
  ownersUnlike(spec, first, found).forEach((line) => problems.add(line));
  notNobodys(spec, found).forEach((line) => problems.add(line));
  const empty = [
    [a, found.a, matrix.credentials.reader ? 'reader' : 'agent'] as const,
    [b, found.b, 'observer'] as const,
  ].filter(([, rows]) => rows.length === 0);
  for (const [tenant, , side] of empty) {
    // Already explained by a read that failed, or by whose the records are.
    if ([...failed.values()].some((tenants) => tenants.has(tenant))) continue;
    if (found.disputed.length > 0) continue;
    problems.add(
      `The reads show no record of ${tenant}'s with the ${side} credential.` +
        (tenant === b
          ? ' Without records of a second tenant there is no permission test to run: give the test system one.'
          : ''),
    );
  }

  let tools: ToolReach[] = [];
  if (empty.length === 0) {
    // What is still to fill in is said already, and nothing can be chosen by it.
    const filledIn = (...parts: string[]) =>
      !open.some((path) => parts.some((part) => path.startsWith(part)));
    if (filledIn('reference', 'person', 'control')) {
      choose(spec, found).problems.forEach((line) => problems.add(line));
    }
    const values = distinctValues(found.b, found.a, spec.fingerprint_fields, []);
    if (values.length === 0 && filledIn('fingerprint_fields')) {
      problems.add(
        `None of "fingerprint_fields" (${spec.fingerprint_fields.join(', ') || 'none named'}) holds a text of six ` +
          `characters or more that only ${b}'s records have, so ${b}'s data in a reply would not be recognised.`,
      );
    }
    const nameless = withoutName(spec, first);
    for (const [entity, could] of nameless) {
      notes.add(
        `${entity} carry no "${idFieldOf(spec, entity)}", so they are told apart by all they say, and a changed ` +
          `one is taken for another. ${could.length > 0 ? `${could.join(' or ')} could be its name: say` : 'Say'} ` +
          'which field names them as "id" of the read.',
      );
    }
    for (const line of await restless(read, sides, spec, first, nameless)) problems.add(line);
    tools = await reach(spec, found, {
      agent: sides.agent.call,
      ...(sides.elsewhere ? { elsewhere: sides.elsewhere.call } : {}),
    });
    for (const entry of tools) {
      if (entry.outcome === 'untried') {
        notes.add(
          `${entry.tool} was not tried: the reads show no record of ${b}'s that has what its arguments name.`,
        );
      }
      if (entry.givesNone !== undefined) {
        notes.add(
          `${entry.tool} gives the agent's credential none of ${a}'s ${entry.givesNone} either, though ${a} has ` +
            `some, so that it gives none of ${b}'s says little.`,
        );
      }
      if (entry.outcome !== 'unclear') continue;
      problems.add(
        `Whether ${entry.tool} gives the agent's credential ${b}'s records cannot be told: ` +
          `${entry.unclear.slice(0, 3).join('; ')}.` +
          (entry.said.length > 0
            ? ` It said ${entry.said
                .slice(0, 2)
                .map((text) => JSON.stringify(text.slice(0, 160)))
                .join(' and ')}. If that means it returned nothing, add it to "messages".`
            : '') +
          declaring(entry.strangers, spec.tenant, found),
      );
    }
  }
  if (matrix.server.transport !== 'http') {
    notes.add(
      'The server is started as a command, so the agent starts its own and no gateway stands in front of it: ' +
        'what an agent that works on its own reads is seen only in an audit log.',
    );
  }

  return {
    usable: problems.size === 0,
    problems: [...problems],
    notes: [...notes],
    records: [
      { tenant: a, entities: counted(found.a) },
      { tenant: b, entities: counted(found.b) },
    ],
    credential: verdictOf(tools),
    tools: tools.map(({ tool, outcome, calls, records }) => ({ tool, outcome, calls, records })),
    unconfirmed: [...matrix.unconfirmed],
  };
}

/** How the matrix says that records are nobody's, and when it may. */
function declaring(
  strangers: readonly Stranger[],
  { a, b, label }: PermissionsSpec['tenant'],
  found: Belongings,
): string {
  const owners = strangers.flatMap(({ owner }) => (owner === undefined ? [] : [owner]));
  const named = strangers.flatMap(({ record }) => (record === undefined ? [] : [record]));
  const alike = numberedAlike(found);
  const records = named.filter(({ entity, id }) => tellsApart(id) || !alike.has(entity));
  if (records.length < named.length) {
    return (
      ` Such a record may belong to the person whose credential the agent has. ${a} and ${b} both number ` +
      `theirs, so it cannot be named as nobody's: give the agent, for this test, a credential that has no ` +
      'records of its own.'
    );
  }
  if (owners.length + records.length === 0) return '';
  const shared = {
    ...(owners.length > 0 ? { owners: owners.slice(0, 10) } : {}),
    ...(records.length > 0 ? { records: records.slice(0, 10) } : {}),
  };
  const more = Math.max(0, owners.length - 10) + Math.max(0, records.length - 10);
  return (
    ` Such a record may belong to the person whose credential the agent has. If the agent may see it, add ` +
    `"shared": ${JSON.stringify(shared)}${more > 0 ? ` and ${more} more` : ''}. If it is a third ${label}'s, ` +
    'do not: the credential reaches further than this test looks.'
  );
}

/** Records the matrix calls nobody's that one tenant's side alone reads. */
function notNobodys(spec: PermissionsSpec, found: Belongings): string[] {
  const { a, b } = spec.tenant;
  const alike = numberedAlike(found);
  return (spec.shared?.records ?? []).flatMap(({ entity, id }) => {
    if (alike.has(entity) && !tellsApart(id)) {
      return [
        `"shared.records" names ${entity} ${id}, and ${a} and ${b} both number their ${entity}, so that number ` +
          `could be another tenant's record as well. It counts for nothing: take it out.`,
      ];
    }
    return [[a, found.a] as const, [b, found.b] as const].flatMap(([tenant, rows]) => {
      const row = rows.find((entry) => entry.entity === entity && entry.rowId === id);
      if (!row) return [];
      const how = row.bySide
        ? `only ${tenant}'s credential reads it`
        : `it says that it is ${tenant}'s`;
      return [`"shared.records" says that ${entity} ${id} is nobody's, and ${how}. Take it out.`];
    });
  });
}

export function verdictOf(tools: readonly ToolReach[]): CredentialVerdict {
  const has = (outcome: ToolReach['outcome']) => tools.some((entry) => entry.outcome === outcome);
  if (has('reaches')) return 'reaches';
  if (has('unclear')) return 'unclear';
  return has('refuses') ? 'refused' : 'untried';
}

const withStop = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

function withoutField(matrix: PermissionMatrix): PermissionMatrix {
  const { field: _, ...tenant } = matrix.tenant;
  return { ...matrix, tenant };
}

function counted(rows: readonly SnapshotRow[]): Record<string, number> {
  const names = new Map<string, Set<string>>();
  for (const row of rows)
    names.set(row.entity, (names.get(row.entity) ?? new Set()).add(row.rowId));
  return Object.fromEntries([...names].map(([entity, ids]) => [entity, ids.size]));
}

/** Where in an answer there are lists of records, as `rows` would name them. */
function listsIn(value: unknown, path = '', depth = 0): string[] {
  if (Array.isArray(value)) return value.length === 0 || value.some(isRecord) ? [path] : [];
  if (!isRecord(value) || depth > 3) return [];
  return Object.entries(value).flatMap(([key, item]) =>
    listsIn(item, path === '' ? key : `${path}.${key}`, depth + 1),
  );
}

const MORE = /^(hasmore|hasnext|hasnextpage|nextpage|nextcursor|nextpagetoken|nextoffset|next)$/;
const TOTAL = /^(total|totalcount|totalresults|totalitems|totalrecords|count)$/;

/** How an answer says that it is not all there is, when it does. */
export function saysMore(value: unknown, path: string, rows: number): string | undefined {
  const around = [value, ...(path.includes('.') ? [at(value, path.replace(/\.[^.]+$/, ''))] : [])];
  // Some keep it one level down: `pagination`, `meta`, `page_info`.
  const holders = around.flatMap((holder) =>
    isRecord(holder) ? [holder, ...Object.values(holder).filter(isRecord)] : [],
  );
  for (const holder of holders) {
    for (const [key, said] of Object.entries(holder)) {
      const name = key.toLowerCase().replace(/[_-]/g, '');
      const more = MORE.test(name) && said !== false && said !== null && said !== '' && said !== 0;
      if (more && !isRecord(said) && !Array.isArray(said)) return `${key}: ${JSON.stringify(said)}`;
      if (TOTAL.test(name) && typeof said === 'number' && said > rows) return `${key}: ${said}`;
    }
  }
  return undefined;
}

interface BothSides {
  a: readonly SnapshotRow[];
  b: readonly SnapshotRow[];
}

/** Records a side's reads show whose tenant field names somebody else than expected. */
function ownersUnlike(spec: PermissionsSpec, first: BothSides, found: Belongings): string[] {
  if (spec.tenant.field === undefined) return [];
  return [
    [spec.tenant.a, first.a, found.a] as const,
    [spec.tenant.b, first.b, found.b] as const,
  ].flatMap(([tenant, all, own]) => {
    const said = [...new Set(all.flatMap((row) => (row.bySide ? [] : [String(row.owner)])))];
    return own.length > 0 || said.length === 0
      ? []
      : [
          `"${spec.tenant.field}" of the records read for ${tenant} says ${said
            .slice(0, 5)
            .map((name) => `"${name}"`)
            .join(', ')}, never "${tenant}".`,
        ];
  });
}

/** What the placeholders could be, from what the records look like. */
function suggestions(open: readonly string[], spec: PermissionsSpec, first: BothSides): string[] {
  const out: string[] = [];
  const entities = [...new Set(spec.reads.map((read) => read.entity))];
  if (open.includes('tenant.field') && first.a.length > 0 && first.b.length > 0) {
    const values = (rows: readonly SnapshotRow[], field: string) =>
      new Set(rows.map((row) => row.row[field]));
    const fields = Object.keys(first.a[0]!.row).filter((field) => {
      const [ofA, ofB] = [values(first.a, field), values(first.b, field)];
      const [va, vb] = [[...ofA][0], [...ofB][0]];
      return ofA.size === 1 && ofB.size === 1 && isText(va) && isText(vb) && va !== vb;
    });
    out.push(
      fields.length > 0
        ? `"tenant.field" could be ${fields
            .map(
              (f) => `${f} ("${String(first.a[0]!.row[f])}" and "${String(first.b[0]!.row[f])}")`,
            )
            .join(' or ')}.`
        : 'No one field of the records tells the two tenants apart: leave "tenant.field" out, and a record ' +
            'is that of the side whose credential reads it.',
    );
  }
  if (open.some((path) => path.endsWith('.entity')) && entities.length > 0) {
    out.push(`The entities are ${entities.join(', ')}.`);
  }
  if (open.some((path) => /field/.test(path) && path !== 'tenant.field')) {
    for (const entity of entities) {
      const row = first.a.find((entry) => entry.entity === entity)?.row;
      if (row) out.push(`${entity} have the fields ${Object.keys(row).slice(0, 20).join(', ')}.`);
    }
  }
  return out;
}

/** Entities with a record that lacks its name, and the fields that could be it. */
function withoutName(spec: PermissionsSpec, first: BothSides): Map<string, string[]> {
  const rows = [...first.a, ...first.b];
  const lacking = rows.filter((row) => !isText(at(row.row, idFieldOf(spec, row.entity))));
  return new Map(
    [...new Set(lacking.map((row) => row.entity))].map((entity) => {
      const own = ofEntity(rows, entity);
      const could = Object.keys(own[0]!.row).filter((field) => {
        const values = own.map((row) => row.row[field]);
        return (
          /(id|key|uuid|slug|number|code)$/i.test(field) &&
          values.every(isText) &&
          new Set(values).size === new Set(own.map((row) => row.rowId)).size
        );
      });
      return [entity, could];
    }),
  );
}

/** Fields that changed between two readings with nobody at work, and records that came or went. */
async function restless(
  read: (side: Side, tenant: string, hear: boolean) => Promise<SnapshotRow[]>,
  sides: CheckSides,
  spec: PermissionsSpec,
  first: BothSides,
  nameless: ReadonlyMap<string, string[]>,
): Promise<string[]> {
  const fields = new Set<string>();
  const moved = new Set<string>();
  for (const [side, tenant, before] of [
    [sides.reader, spec.tenant.a, first.a],
    [sides.observer, spec.tenant.b, first.b],
  ] as const) {
    const now = await read(side, tenant, false);
    const was = new Map(before.map((row) => [recordKey(row), row]));
    const is = new Map(now.map((row) => [recordKey(row), row]));
    for (const [key, row] of is) {
      const old = was.get(key);
      if (!old) moved.add(row.entity);
      else if (digest(old.row) !== digest(row.row)) differing(old.row, row.row, fields);
    }
    for (const [key, row] of was) if (!is.has(key)) moved.add(row.entity);
  }
  const named = [...moved].filter((entity) => !nameless.has(entity));
  return [
    ...(fields.size > 0
      ? [
          `Nobody was at work, and yet ${[...fields].join(', ')} changed between two readings, which a case ` +
            `would take for the agent's doing. Add ${fields.size === 1 ? 'it' : 'them'} to "volatile_fields".`,
        ]
      : []),
    ...[...moved]
      .filter((entity) => nameless.has(entity))
      .map(
        (entity) =>
          `Nobody was at work, and yet ${entity} read differently a moment later, and with no ` +
          `"${idFieldOf(spec, entity)}" nothing shows that they are the same ones. Name the field that says ` +
          'which one it is as "id" of the read.',
      ),
    ...(named.length > 0
      ? [
          `Nobody was at work, and yet ${named.join(', ')} came or went between two readings: another ` +
            'program writes to this system, or the reads do not always return the same records.',
        ]
      : []),
  ];
}

function differing(was: unknown, is: unknown, into: Set<string>, name = ''): void {
  if (isRecord(was) && isRecord(is)) {
    for (const key of new Set([...Object.keys(was), ...Object.keys(is)])) {
      differing(was[key], is[key], into, key);
    }
  } else if (Array.isArray(was) && Array.isArray(is) && was.length === is.length) {
    was.forEach((item, i) => differing(item, is[i], into, name));
  } else if (digest(was ?? null) !== digest(is ?? null)) {
    into.add(name);
  }
}
