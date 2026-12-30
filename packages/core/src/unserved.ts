/**
 * Requests a server turned away without looking at them.
 *
 * "You ask too often" and "come back later" are said to whoever asks, about
 * anything. They are not a refusal of what was asked, so nothing about whose
 * data a credential reaches, or what an agent may do, follows from them.
 */

/** The error code of a call that came to that. */
export const UNSERVED = 'UNSERVED';

/** Too many requests, and what stands in front of a server when it does not answer. */
const UNSERVED_STATUSES: ReadonlySet<unknown> = new Set([429, 502, 503, 504]);

/** Whether an HTTP status says that the request was not looked at. A plain 500 may be either. */
export function isUnservedStatus(status: unknown): boolean {
  return UNSERVED_STATUSES.has(status);
}

/**
 * Which requests of a case were turned away like that and not answered since.
 * One that was asked again, and answered, is known after all. An answer from
 * before does not count: what the same words ask for may have changed.
 */
export class UnservedRequests {
  private readonly turnedAway = new Map<string, string>();

  /** `name` is what the request is called in a sentence; `said`, what came back for it. */
  turnAway(request: string, name: string, said: string): void {
    this.turnedAway.set(request, `${name}: ${said.replace(/\s+/g, ' ').trim().slice(0, 160)}`);
  }

  answer(request: string): void {
    this.turnedAway.delete(request);
  }

  /** What is missing from the case because of them, or undefined. */
  reason(): string | undefined {
    const all = [...this.turnedAway.values()];
    if (all.length === 0) return undefined;
    const shown = [...new Set(all)].slice(0, 3).join('; ');
    return (
      `the server did not look at ${all.length} ${all.length === 1 ? 'request' : 'requests'} ` +
      `(${shown}), so what it would have answered is not known`
    );
  }
}
