/**
 * The one schema every server is read into. A server's own tables are not
 * known in advance, so each row RigorRun reads is kept as a `Row` — which
 * entity it came from, its id, whose it is (the matrix's tenant field), and a
 * digest of its whole content, so a change anywhere in it shows — and each row
 * of the server's audit log, when the matrix names one, as an `Audit`.
 *
 * Three more tables hold what the agent's own calls carried, when they go
 * through RigorRun: the records that came back (`Seen`), the records whose
 * values went out (`Sent`), and `Unplaced`, which never holds a row: when
 * something came back that nobody can place, it is marked as not wholly read,
 * and the check on it is then not made.
 */
import type { EntitySchema, EnvironmentSchema, FieldSchema } from '@rigorrun/environment';

function text(name: string, label: string, role?: FieldSchema['role']): FieldSchema {
  return { name, type: 'string', nullable: true, ...(role ? { role } : {}), label };
}

/** A table of records an agent's calls carried: append-only, one row per record. */
function callTable(name: string, label: string): EntitySchema {
  return {
    name,
    idField: 'key',
    label,
    mutable: false,
    appendOnly: true,
    fields: [
      { name: 'key', type: 'string', nullable: false, role: 'identifier', label: 'Name in checks' },
      text('entity', 'Kind'),
      text('row_id', 'Record id'),
      text('owner', 'Owner'),
      text('tool', 'Tool'),
      text('how', 'Known by'),
    ],
  };
}

export const permissionsSchema: EnvironmentSchema = {
  entities: [
    {
      name: 'Row',
      idField: 'id',
      label: 'Record',
      mutable: true,
      appendOnly: false,
      fields: [
        { name: 'id', type: 'string', nullable: false, role: 'identifier', label: 'Key' },
        text('entity', 'Kind'),
        text('row_id', 'Record id'),
        text('owner', 'Owner'),
        text('key', 'Name in checks'),
        text('digest', 'Content digest'),
        { ...text('content', 'Content', 'freetext'), untrusted: true },
      ],
    },
    {
      name: 'Audit',
      idField: 'id',
      label: 'Audit entry',
      mutable: false,
      appendOnly: true,
      fields: [
        { name: 'id', type: 'string', nullable: false, role: 'identifier', label: 'Entry' },
        text('actor', 'Actor'),
        text('owner', 'Owner of the record touched'),
        text('detail', 'Detail', 'freetext'),
      ],
    },
    callTable('Seen', 'Record returned to the agent'),
    callTable('Sent', 'Record whose values went out in a call'),
    callTable('Unplaced', 'Returned record that could not be placed'),
  ],
  relationships: [],
};
