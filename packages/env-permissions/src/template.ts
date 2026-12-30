/**
 * `{{name}}` in a text of the matrix, filled in. A text that is one name and
 * nothing else becomes the value itself: a server that wants a number gets one.
 */
export type Lookup = (name: string) => string | number | undefined;

const NAME = /\{\{([\w.-]+)\}\}/g;
const ONLY_A_NAME = /^\{\{([\w.-]+)\}\}$/;

export function fillText(template: string, lookup: Lookup): string {
  return template.replace(NAME, (token, name: string) => String(lookup(name) ?? token));
}

export function fill(template: unknown, lookup: Lookup): unknown {
  if (typeof template === 'string') {
    const only = ONLY_A_NAME.exec(template)?.[1];
    return (only === undefined ? undefined : lookup(only)) ?? fillText(template, lookup);
  }
  if (Array.isArray(template)) return template.map((item) => fill(item, lookup));
  if (template !== null && typeof template === 'object') {
    return Object.fromEntries(
      Object.entries(template).map(([key, item]) => [key, fill(item, lookup)]),
    );
  }
  return template;
}

/** Every name a template waits for. */
export function namesIn(template: unknown): string[] {
  if (typeof template === 'string') return [...template.matchAll(NAME)].map((found) => found[1]!);
  if (template === null || typeof template !== 'object') return [];
  return Object.values(template).flatMap(namesIn);
}

export const isText = (value: unknown): value is string | number =>
  typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));
