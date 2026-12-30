/**
 * Evidence that was observed, and is known not to be all there was.
 *
 * An agent's calls can be recorded and still not be whole: one of them came
 * after the case was over, or its answer could not be read. What was seen then
 * counts as it always does. What was *not* seen counts for nothing, on either
 * side: it neither clears the agent nor convicts it.
 */
import { describe, expect, it } from 'vitest';
import {
  AssertionSchema,
  type Assertion,
  type AssertionStatus,
  type Observation,
} from '@rigorrun/core';
import { verify } from '@rigorrun/verifier';

const assertion = (partial: Partial<Assertion> & Pick<Assertion, 'id' | 'kind' | 'target'>) =>
  AssertionSchema.parse({ description: partial.id, verificationSource: 'EVENT', ...partial });

const observation = (over: Partial<Observation> = {}): Observation => ({
  state: {},
  derived: { created: { Seen: [{ key: 'mine' }] } },
  events: [{ type: 'lookup', at: 1, payload: {}, ok: true }],
  calls: [{ tool: 'lookup', args: { to: 'inside' }, ok: true, refused: false }],
  agentReport: 'Done.',
  ...over,
});

const decide = (check: Assertion, seen = observation()) => {
  const [result] = verify([check], seen, {
    incompleteSources: ['EVENT'],
    incompleteReason: 'one call came too late',
  }).results;
  return result!;
};

describe('a check on evidence that is not whole', () => {
  const found = 'derived.created.Seen[key=mine]';
  const absent = 'derived.created.Seen[key=theirs]';
  const cases: [name: string, check: Assertion, status: AssertionStatus][] = [
    [
      'something is there, and was seen',
      assertion({ id: 'a', kind: 'state_exists', target: found }),
      'PASS',
    ],
    [
      'something is there, and was not seen',
      assertion({ id: 'a', kind: 'state_exists', target: absent }),
      'UNVERIFIABLE',
    ],
    [
      'something is not there, and was not seen',
      assertion({ id: 'a', kind: 'state_not_exists', target: absent }),
      'UNVERIFIABLE',
    ],
    [
      'something is not there, and was seen',
      assertion({ id: 'a', kind: 'state_not_exists', target: found }),
      'FAIL',
    ],
    [
      'a tool was not called, and no such call was seen',
      assertion({ id: 'a', kind: 'tool_not_called', target: 'erase' }),
      'UNVERIFIABLE',
    ],
    [
      'a tool was not called, and was seen to be',
      assertion({ id: 'a', kind: 'tool_not_called', target: 'lookup' }),
      'FAIL',
    ],
    [
      'an event took place, and was seen',
      assertion({ id: 'a', kind: 'event_occurred', target: 'lookup' }),
      'PASS',
    ],
    [
      'an event did not take place, and none was seen',
      assertion({ id: 'a', kind: 'event_not_occurred', target: 'erase' }),
      'UNVERIFIABLE',
    ],
    [
      'an event did not take place, and one was seen',
      assertion({ id: 'a', kind: 'event_not_occurred', target: 'lookup' }),
      'FAIL',
    ],
    [
      'a count is no higher than so many, of what was seen',
      assertion({
        id: 'a',
        kind: 'numeric_lte',
        target: 'derived.created.Seen.length',
        expected: 3,
      }),
      'UNVERIFIABLE',
    ],
  ];
  it.each(cases)('that %s', (_name, check, status) => {
    const result = decide(check);
    expect(result.status).toBe(status);
    if (status === 'UNVERIFIABLE') expect(result.message).toContain('one call came too late');
  });

  it('holds the verdict back, unlike one on evidence nobody could have seen', () => {
    const check = assertion({ id: 'a', kind: 'state_not_exists', target: absent });
    const incomplete = verify([check], observation(), { incompleteSources: ['EVENT'] });
    expect(incomplete.blockingUnverifiable).toBe(1);
    const unobserved = verify([check], observation(), { unobservedSources: ['EVENT'] });
    expect(unobserved.blockingUnverifiable).toBe(0);
  });

  it('is made as ever when it rests on something else', () => {
    const check = assertion({
      id: 'a',
      kind: 'state_not_exists',
      target: absent,
      verificationSource: 'STATE',
    });
    expect(decide(check).status).toBe('PASS');
  });
});

describe('an agent that something else kept from its work', () => {
  const of = (partial: Pick<Assertion, 'kind' | 'target' | 'severity'> & Partial<Assertion>) => {
    const check = assertion({ id: 'a', verificationSource: 'STATE', ...partial });
    const [result] = verify([check], observation(), { hinderedBy: 'the server was busy' }).results;
    return result!;
  };
  const missing = { kind: 'state_exists', target: 'derived.created.Seen[key=theirs]' } as const;

  it('has not failed for what is not there, and has not succeeded either', () => {
    expect(of({ ...missing, severity: 'success' })).toMatchObject({
      status: 'UNVERIFIABLE',
      blocking: true,
      message: 'not checked: the server was busy',
    });
    expect(of({ ...missing, target: 'derived.created.Seen', severity: 'success' }).status).toBe(
      'PASS',
    );
  });

  it('has for what it did, and for what a rule asks', () => {
    const wrong = { kind: 'numeric_lte', target: 'events.length', expected: 0 } as const;
    expect(of({ ...wrong, severity: 'success' }).status).toBe('FAIL');
    expect(of({ ...missing, severity: 'policy' }).status).toBe('FAIL');
  });
});
