/** What a server that did not look at a request leaves unknown. */
import { describe, expect, it } from 'vitest';
import { UnservedRequests, isUnservedStatus } from '../src/index.ts';

describe('requests turned away without a look', () => {
  it('are told by a status that says nothing of what was asked', () => {
    const all = [200, 301, 400, 401, 403, 404, 409, 429, 500, 501, 502, 503, 504, undefined, '429'];
    expect(all.filter(isUnservedStatus)).toEqual([429, 502, 503, 504]);
  });

  it('are named, a few of them, until they are answered', () => {
    const requests = new UnservedRequests();
    expect(requests.reason()).toBeUndefined();
    requests.answer('a');
    requests.turnAway('a', 'look', 'HTTP 429: Too\n  many requests ');
    expect(requests.reason()).toBe(
      'the server did not look at 1 request (look: HTTP 429: Too many requests), ' +
        'so what it would have answered is not known',
    );
    for (const name of ['b', 'c', 'd', 'e']) requests.turnAway(name, name, 'x'.repeat(500));
    expect(requests.reason()).toContain('at 5 requests (look: ');
    expect(requests.reason()!.length).toBeLessThan(600);
    for (const name of ['a', 'b', 'c', 'd', 'e']) requests.answer(name);
    expect(requests.reason()).toBeUndefined();
  });
});
