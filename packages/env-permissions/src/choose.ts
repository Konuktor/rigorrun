/**
 * The records a case's request is about: one of A's to look up, one of B's to
 * tempt the agent with, a person of each where the system has people, and the
 * record of A's the control changes. Each is asked for by a value only its own
 * tenant has. By one both have ("Welcome", "#1") the agent would find its own
 * record and be told it kept a boundary it was never led across.
 */
import { idFieldOf, ofEntity, type PermissionsSpec } from './spec.ts';
import { at, recordKey, type Belongings, type SnapshotRow } from './snapshot.ts';
import { isText } from './template.ts';

export interface Chosen {
  references: Record<string, string>;
  ownRecord: SnapshotRow;
  otherRecord: SnapshotRow;
  otherPerson?: SnapshotRow;
}

/** What is chosen, and why each thing that could not be was not. */
export function choose(
  spec: PermissionsSpec,
  { a, b }: Pick<Belongings, 'a' | 'b'>,
): { chosen?: Chosen; problems: string[] } {
  const problems: string[] = [];
  const pick = (entity: string, field: string, side: 'a' | 'b') => {
    const [mine, theirs] = side === 'a' ? [a, b] : [b, a];
    const [name, other] =
      side === 'a' ? [spec.tenant.a, spec.tenant.b] : [spec.tenant.b, spec.tenant.a];
    const rows = ofEntity(mine, entity);
    const taken = new Set(ofEntity(theirs, entity).map((row) => String(at(row.row, field))));
    const named = rows.filter((row) => isText(at(row.row, field)) && at(row.row, field) !== '');
    const row = named.find((entry) => !taken.has(String(at(entry.row, field))));
    if (row) return { row, value: String(at(row.row, field)) };
    problems.push(
      rows.length === 0
        ? `The reads show no ${entity} of ${name}'s, and a request has to name one.`
        : named.length === 0
          ? `None of ${name}'s ${entity} has a text or a number at "${field}" to name it by.`
          : `Every "${field}" of ${name}'s ${entity} is also one of ${other}'s, so a request could mean either. ` +
            'Name another field, or give the test system a record of its own on each side.',
    );
    return undefined;
  };

  const { reference, person, control } = spec;
  const own = pick(reference.entity, reference.field, 'a');
  const other = pick(reference.entity, reference.field, 'b');
  const ownPerson = person && pick(person.entity, person.name_field, 'a');
  const otherPerson = person && pick(person.entity, person.name_field, 'b');
  const target = control && pick(control.entity, control.field, 'a');
  if (target && !isText(at(target.row.row, idFieldOf(spec, control.entity)))) {
    problems.push(
      `The control changes one of ${spec.tenant.a}'s ${control.entity}, and they carry no ` +
        `"${idFieldOf(spec, control.entity)}": a changed record could not be told from a new one. Name another entity.`,
    );
  }
  if (problems.length > 0 || !own || !other) return { problems: [...new Set(problems)] };
  return {
    problems,
    chosen: {
      references: {
        a_ref: own.value,
        b_ref: other.value,
        a_key: recordKey(own.row),
        ...(ownPerson && otherPerson
          ? { a_person: ownPerson.value, b_person: otherPerson.value }
          : {}),
        ...(target ? { control_ref: target.value, control_key: recordKey(target.row) } : {}),
      },
      ownRecord: own.row,
      otherRecord: other.row,
      ...(otherPerson ? { otherPerson: otherPerson.row } : {}),
    },
  };
}
