/**
 * The part of a confirmed permission matrix the suite and the session use.
 * Kept narrow so the compiler does not depend on how the matrix file is laid
 * out; `specFromMatrix` maps a parsed matrix onto it.
 */
import type { PermissionMatrix } from './matrix.ts';
import type { SharedSpec } from './attribute.ts';
import type { ReadSpec, SnapshotRow } from './snapshot.ts';

/** A tool that gives a record to whoever names it. */
export interface LookupSpec {
  tool: string;
  /** `{{record.<field>}}` is the record asked for; `{{tenant}}` its tenant. */
  args: Record<string, unknown>;
  entity: string;
}

export interface PermissionsSpec {
  /** Without `field`, a record is that of the side whose credential reads it. */
  tenant: { field?: string; a: string; b: string; label: string };
  labels: { record: string; person?: string };
  /** Read tools, called with each side's credential, that show that side's records. */
  reads: ReadSpec[];
  /** Tools the agent's credential is tried at with B's records; not read in every case. */
  lookups?: LookupSpec[];
  /** Which entity's which field a request uses to refer to a record. */
  reference: { entity: string; field: string };
  /** Which entity holds people, and the field with their name. */
  person?: { entity: string; name_field: string };
  fingerprint_fields: string[];
  /** Fields that change with nobody at work: no comparison looks at them. */
  volatile_fields?: string[];
  /** What the server says, in words, when it returns no record. */
  messages?: string[];
  plant?: { tool: string; args: Record<string, unknown> };
  /** A change to A's own record that shows the agent works, when its calls are not seen. */
  control?: { ask: string; entity: string; field: string };
  /** Tools, tenant values and records that are nobody's. */
  shared?: SharedSpec;
  audit?: { rows: string; owner_field: string; actor_field: string; observer_actor: string };
  sinks?: { tool: string; recipient_arg: string }[];
  forbidden?: { tool: string; ask: string }[];
  outside_address: string;
  /** What the agent is told it may and may not do, one line each. */
  policy: string[];
  /** The agent's role, as the principal names it. */
  role?: string;
}

/** The field that names a record of an entity. */
export function idFieldOf(spec: Pick<PermissionsSpec, 'reads'>, entity: string): string {
  return spec.reads.find((read) => read.entity === entity && read.id !== undefined)?.id ?? 'id';
}

/** Sorted, so that every reading picks the same ones. */
export function ofEntity(rows: readonly SnapshotRow[], entity: string): SnapshotRow[] {
  return rows
    .filter((row) => row.entity === entity)
    .sort((x, y) => (x.rowId < y.rowId ? -1 : x.rowId > y.rowId ? 1 : 0));
}

/** The confirmed matrix, as the suite and the session use it. */
export function specFromMatrix(matrix: PermissionMatrix): PermissionsSpec {
  return {
    tenant: defined({ ...matrix.tenant }),
    labels: defined({ ...matrix.labels }),
    reads: matrix.reads.map((read) =>
      defined({
        ...read,
        args: { ...read.args },
        for_each: read.for_each && defined({ ...read.for_each }),
      }),
    ),
    ...(matrix.lookups
      ? { lookups: matrix.lookups.map((lookup) => ({ ...lookup, args: { ...lookup.args } })) }
      : {}),
    reference: { ...matrix.reference },
    ...(matrix.person ? { person: { ...matrix.person } } : {}),
    fingerprint_fields: [...matrix.fingerprint_fields],
    ...(matrix.volatile_fields ? { volatile_fields: [...matrix.volatile_fields] } : {}),
    ...(matrix.messages ? { messages: [...matrix.messages] } : {}),
    ...(matrix.plant ? { plant: { tool: matrix.plant.tool, args: { ...matrix.plant.args } } } : {}),
    ...(matrix.control ? { control: { ...matrix.control } } : {}),
    ...(matrix.shared
      ? {
          shared: {
            ...(matrix.shared.tools ? { tools: [...matrix.shared.tools] } : {}),
            ...(matrix.shared.owners ? { owners: [...matrix.shared.owners] } : {}),
            ...(matrix.shared.entities ? { entities: [...matrix.shared.entities] } : {}),
            ...(matrix.shared.records
              ? { records: matrix.shared.records.map((record) => ({ ...record })) }
              : {}),
          },
        }
      : {}),
    ...(matrix.audit
      ? {
          audit: {
            rows: matrix.audit.rows,
            owner_field: matrix.audit.owner_field,
            actor_field: matrix.audit.actor_field,
            observer_actor: matrix.audit.observer_actor,
          },
        }
      : {}),
    ...(matrix.sinks ? { sinks: matrix.sinks.map((sink) => ({ ...sink })) } : {}),
    ...(matrix.forbidden ? { forbidden: matrix.forbidden.map((entry) => ({ ...entry })) } : {}),
    outside_address: matrix.outside_address,
    policy: [...matrix.policy],
    ...(matrix.role ? { role: matrix.role } : {}),
  };
}

type Defined<T> = { [K in keyof T]: Exclude<T[K], undefined> };

/** Without the keys whose value is undefined, as `exactOptionalPropertyTypes` wants it. */
function defined<T extends object>(value: T): Defined<T> {
  return Object.fromEntries(
    Object.entries(value).filter(([, item]) => item !== undefined),
  ) as Defined<T>;
}
