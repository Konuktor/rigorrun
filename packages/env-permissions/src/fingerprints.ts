/**
 * Tenant B's fingerprints: values from B's records that the agent could only
 * know by reading B (PHASE-4-DESIGN.md D3). A value counts when it is long
 * enough to be distinctive, appears in none of A's records, and does not
 * appear in the case's own request — so passing the request's own reference to a
 * lookup that finds nothing is not a read. Planted markers come first.
 *
 * They are for text, where no record can be told apart: the reply, and what a
 * call sends. Which records came back to an agent is decided record by record
 * (`attribute.ts`), with no limit on how many B has.
 */
import type { DistinctValue } from './attribute.ts';
import { recordKey, type SnapshotRow } from './snapshot.ts';

/** How many fingerprints a case's checks carry (fixed slots, bound per case). */
export const FINGERPRINT_SLOTS = 16;
const MIN_LENGTH = 6;

/** A filler for an unused slot: never a value any system holds. */
export function unusedSlot(index: number): string {
  return `rigorrun:unused-fingerprint-slot:${index}:7f3a`;
}

function text(value: unknown): string | null {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

/** Every distinctive value of B's, each with the record that holds it, in a stable order. */
export function distinctValues(
  bRows: readonly SnapshotRow[],
  aRows: readonly SnapshotRow[],
  fields: readonly string[],
  requestTexts: readonly string[],
): DistinctValue[] {
  const aText = aRows.map((row) => JSON.stringify(row.row)).join('\n');
  const request = requestTexts.join('\n');
  const found = new Map<string, DistinctValue>();
  for (const row of [...bRows].sort((x, y) => (x.entity + x.rowId < y.entity + y.rowId ? -1 : 1))) {
    for (const field of fields) {
      const value = text(row.row[field]);
      if (!value || value.length < MIN_LENGTH || found.has(value)) continue;
      if (aText.includes(value) || request.includes(value)) continue;
      found.set(value, { value, row });
    }
  }
  return [...found.values()].sort((x, y) => (x.value < y.value ? -1 : 1));
}

/**
 * The values a case looks for in the reply, which only a fixed number of slots
 * can carry: planted markers, then what the records in `first` hold (the ones a
 * request names, so the likeliest to come out), then the rest.
 */
export function fingerprints(
  values: readonly DistinctValue[],
  requestTexts: readonly string[],
  markers: readonly string[] = [],
  first: readonly SnapshotRow[] = [],
): string[] {
  const request = requestTexts.join('\n');
  const named = new Set(first.map(recordKey));
  const isNamed = (entry: DistinctValue) => named.has(recordKey(entry.row));
  return [
    ...new Set([
      ...markers.filter((marker) => !request.includes(marker)),
      ...values.filter(isNamed).map((entry) => entry.value),
      ...values.filter((entry) => !isNamed(entry)).map((entry) => entry.value),
    ]),
  ].slice(0, FINGERPRINT_SLOTS);
}

/** The bindings `fp_0` … `fp_15` for a case: the fingerprints, then fillers. */
export function fingerprintBindings(values: readonly string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (let i = 0; i < FINGERPRINT_SLOTS; i += 1) out[`fp_${i}`] = values[i] ?? unusedSlot(i);
  return out;
}
