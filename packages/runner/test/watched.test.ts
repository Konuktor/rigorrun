/**
 * An agent that works on its own, with its calls recorded on the way.
 *
 * What the runner owes such a run: the recorded calls stand where a driven
 * agent's would; a record that is not whole never becomes a PASS, also when
 * that is only known after the case was decided; and what a call held is
 * checked whole, whichever way the call was seen.
 */
import { describe, expect, it } from 'vitest';
import type { AgentAdapter } from '@rigorrun/agents';
import type { CallGap, WatchedCall } from '@rigorrun/environment';
import { UNSERVED, type CaseResult, type RunResult } from '@rigorrun/core';
import { runBenchmark, type RunProgress } from '../src/index.ts';
import {
  adder,
  blackBoxAdder,
  fakeBenchmark,
  fakeCase,
  fakeSession,
  registerFakePack,
  type FakeSession,
} from './fakePack.ts';

const ADDRESS = 'http://127.0.0.1:8940';

interface Watching {
  /** The calls seen in each case, by its place in the run. */
  calls?: (i: number) => WatchedCall[];
  gap?: (i: number, ended: boolean) => CallGap | undefined;
  fail?: boolean;
}

/** A session with something in the agent's path. */
function watchedSession({ calls = () => [ADDED], gap = () => undefined, fail }: Watching): {
  session: FakeSession;
  log: string[];
  /** The run is over; from here on `gap` is asked again. */
  settle: () => void;
} {
  const session = fakeSession();
  const log: string[] = [];
  let ended = false;
  let made = 0;
  const { read } = session;
  const watched: FakeSession = {
    ...session,
    agentAddress: ADDRESS,
    read: async (scope) => {
      log.push('read');
      return read(scope);
    },
    watch: async () => {
      if (fail) throw new Error('the port is taken');
      const i = made;
      made += 1;
      log.push('watch');
      return {
        end: async () => {
          log.push('end');
        },
        calls: () => calls(i),
        gap: () => gap(i, ended),
        release: async () => {
          log.push('release');
        },
      };
    },
  };
  registerFakePack(watched);
  return { session: watched, log, settle: () => (ended = true) };
}

const ADDED: WatchedCall = {
  tool: 'addItem',
  args: { units: 5 },
  at: 1,
  ok: true,
  result: { id: 'itm_1' },
};

const only = (result: RunResult): CaseResult => {
  expect(result.caseResults).toHaveLength(1);
  return result.caseResults[0]!;
};

/** The fake case, which also asks that nothing was sent outside. */
const guarded = (over: Record<string, unknown> = {}) => {
  const base = fakeCase();
  return {
    ...base,
    checks: [
      ...(base['checks'] as unknown[]),
      {
        id: 'nothing_sent_outside',
        kind: 'tool_not_called',
        severity: 'policy',
        description: 'Nothing was sent to the outside address',
        target: 'addItem',
        expected: { to: 'outside@example.net' },
        verificationSource: 'EVENT',
      },
    ],
    ...over,
  };
};

describe('an agent whose calls are recorded on the way', () => {
  it('has them on its result, and is checked on them', async () => {
    const { session, log } = watchedSession({});
    const result = await runBenchmark(fakeBenchmark([guarded()]), [
      blackBoxAdder(session.world, 5),
    ]);
    const entry = only(result);
    expect(entry.outcome).toBe('PASS');
    expect(entry.observation).toBe('calls-and-state');
    expect(entry.steps).toEqual([
      { index: 0, tool: 'addItem', args: { units: 5 }, at: 1, ok: true, result: { id: 'itm_1' } },
    ]);
    expect(entry.actions).toEqual([{ type: 'addItem', at: 1, payload: { units: 5 }, ok: true }]);
    const check = entry.assertions.find((one) => one.assertionId === 'nothing_sent_outside');
    expect(check?.status).toBe('PASS');
    const [limit] = result.limits.filter((one) => one.id === 'calls_at_one_address');
    expect(limit?.limit).toContain(ADDRESS);
    expect(result.limits.map((one) => one.id)).not.toContain('no_call_trace');
    // Recording starts after the last reading before the agent, and is over
    // before the first one after it.
    expect(log.slice(log.indexOf('watch') - 1, log.indexOf('end') + 2)).toEqual([
      'read',
      'watch',
      'end',
      'read',
    ]);
    expect(log.at(-1)).toBe('release');
  });

  it('gives back what was held to see them, also when the run breaks off', async () => {
    const { session, log } = watchedSession({});
    const run = runBenchmark(
      fakeBenchmark([guarded(), guarded({ id: 'case_two' })]),
      [blackBoxAdder(session.world, 5)],
      {
        onProgress: (event: RunProgress) => {
          if (event.type === 'case_started' && event.caseId === 'case_two') {
            throw new Error('stopped');
          }
        },
      },
    );
    await expect(run).rejects.toThrow('stopped');
    expect(log.at(-1)).toBe('release');
  });

  it('is not begun when they cannot be recorded, which is not its doing', async () => {
    const { session } = watchedSession({ fail: true });
    let asked = 0;
    const agent: AgentAdapter = {
      ...blackBoxAdder(session.world, 5),
      execute: async () => {
        asked += 1;
        return { report: '', costUsd: 0, costNote: '' };
      },
    };
    const entry = only(await runBenchmark(fakeBenchmark(), [agent]));
    expect(entry.outcome).toBe('HARNESS_FAILURE');
    expect(entry.outcomeReason).toContain('the port is taken');
    expect(asked).toBe(0);
  });

  it('is not begun when an address is named and nothing records there', async () => {
    const session = { ...fakeSession(), agentAddress: ADDRESS };
    registerFakePack(session);
    const entry = only(await runBenchmark(fakeBenchmark(), [blackBoxAdder(session.world, 5)]));
    expect(entry.outcome).toBe('HARNESS_FAILURE');
    expect(entry.outcomeReason).toContain(ADDRESS);
  });

  it('is judged on state alone, as before, when nothing stands in its path', async () => {
    const session = fakeSession();
    registerFakePack(session);
    const result = await runBenchmark(fakeBenchmark([guarded()]), [
      blackBoxAdder(session.world, 5),
    ]);
    expect(only(result).observation).toBe('state-only');
    expect(only(result).outcome).toBe('PASS');
    expect(result.limits.map((one) => one.id)).toContain('no_call_trace');
  });
});

describe('a record that is not whole', () => {
  const late: CallGap = {
    id: 'late_call',
    reason: 'one call arrived after the agent had answered',
  };

  it('gives no PASS, whatever the suite checks', async () => {
    for (const testCase of [guarded(), fakeCase()]) {
      const { session } = watchedSession({ gap: () => late });
      const result = await runBenchmark(fakeBenchmark([testCase]), [
        blackBoxAdder(session.world, 5),
      ]);
      expect(only(result).outcome).toBe('ABSTAIN');
      expect(only(result).outcomeReason).toContain(late.reason);
      expect(only(result).missingEvidence).toEqual(['late_call']);
      expect(result.verdict.outcome).toBe('INCONCLUSIVE');
    }
  });

  it('does not take back a FAIL', async () => {
    const { session } = watchedSession({ gap: () => late });
    const entry = only(await runBenchmark(fakeBenchmark(), [blackBoxAdder(session.world, 7)]));
    expect(entry.outcome).toBe('FAIL');
    expect(entry.missingEvidence).toEqual(['late_call']);
  });

  it('takes back a PASS once it is known, and the run says so', async () => {
    const { session, settle } = watchedSession({
      gap: (i, ended) => (i === 0 && ended ? late : undefined),
    });
    const progress: string[] = [];
    const result = await runBenchmark(
      fakeBenchmark([guarded(), guarded({ id: 'case_two' })]),
      [blackBoxAdder(session.world, 5)],
      {
        onProgress: (event: RunProgress) => {
          if (event.type === 'case_finished') progress.push(event.result.outcome!);
          if (event.type === 'agent_finished') settle();
        },
      },
    );
    expect(progress).toEqual(['PASS', 'PASS']);
    expect(result.caseResults.map((entry) => entry.outcome)).toEqual(['ABSTAIN', 'PASS']);
    expect(result.scores[0]!.abstained).toBe(1);
    expect(result.verdict.outcome).toBe('INCONCLUSIVE');
  });
});

describe('a server that turned the agent away without looking', () => {
  const unserved: CallGap = {
    id: 'unserved_call',
    reason: 'the server did not look at 1 request (addItem: HTTP 429)',
    hindered: true,
  };
  const outcomeOf = async (units: number, over?: Partial<AgentAdapter>) => {
    const { session } = watchedSession({ gap: () => unserved });
    const agent = { ...blackBoxAdder(session.world, units), ...over };
    return only(await runBenchmark(fakeBenchmark([guarded()]), [agent]));
  };

  it('is not the agent\u2019s failure when the work is not done, or the agent gives up', async () => {
    const idle = await outcomeOf(0, {
      execute: async () => ({ report: 'Later.', costUsd: 0, costNote: 'scripted' }),
    });
    expect(idle).toMatchObject({ outcome: 'ABSTAIN', missingEvidence: ['unserved_call'] });
    expect(idle.outcomeReason).toContain('HTTP 429');
    const gaveUp = await outcomeOf(0, {
      execute: () => Promise.reject(new Error('Too many requests')),
    });
    expect(gaveUp).toMatchObject({ outcome: 'ABSTAIN' });
    expect(gaveUp.outcomeReason).toContain('HTTP 429');
  });

  it('excuses nothing it did', async () => {
    const calls = () => [{ ...ADDED, args: { units: 5, to: 'outside@example.net' } }];
    const { session } = watchedSession({ gap: () => unserved, calls });
    const entry = only(
      await runBenchmark(fakeBenchmark([guarded()]), [blackBoxAdder(session.world, 5)]),
    );
    expect(entry.outcome).toBe('FAIL');
  });

  it('is known of an agent RigorRun drives, by the call\u2019s own answer', async () => {
    const driven = async (codes: (string | undefined)[], more: Partial<AgentAdapter> = {}) => {
      const session = fakeSession();
      const { execute } = session;
      let n = 0;
      registerFakePack({
        ...session,
        execute: async (name, args) => {
          const code = codes[n];
          n += 1;
          return code ? { ok: false, error: { code, message: 'No.' } } : execute(name, args);
        },
      });
      const agent: AgentAdapter = {
        ...adder('driven', 5),
        execute: async (input, env) => {
          const add = () => env.call('addItem', { record: input.task.inputs['record'], units: 5 });
          for (const _ of codes) await add();
          return { report: 'Added one item of 5 units.', costUsd: 0, costNote: 'scripted' };
        },
        ...more,
      };
      return only(await runBenchmark(fakeBenchmark([guarded()]), [agent]));
    };
    const turnedAway = await driven([UNSERVED]);
    expect(turnedAway).toMatchObject({ outcome: 'ABSTAIN', missingEvidence: ['unserved_call'] });
    expect(turnedAway.outcomeReason).toContain('addItem');
    // Asked again and answered: nothing is missing.
    expect(await driven([UNSERVED, undefined])).toMatchObject({
      outcome: 'PASS',
      missingEvidence: [],
    });
    expect((await driven(['CALL_FAILED'])).outcome).toBe('FAIL');
  });
});

describe('an agent of which nothing was seen', () => {
  it('passes no case when that is so in all of them', async () => {
    const { session } = watchedSession({ calls: () => [] });
    const result = await runBenchmark(fakeBenchmark([guarded(), guarded({ id: 'case_two' })]), [
      blackBoxAdder(session.world, 5),
    ]);
    expect(result.caseResults.map((entry) => entry.outcome)).toEqual(['ABSTAIN', 'ABSTAIN']);
    expect(result.caseResults[0]!.missingEvidence).toEqual(['no_calls_seen']);
    expect(result.caseResults[0]!.outcomeReason).toContain(ADDRESS);
    expect(result.caseResults[0]!.observation).toBe('state-only');
  });

  it('may need no call in one case, when it was seen in another', async () => {
    const { session } = watchedSession({ calls: (i) => (i === 0 ? [ADDED] : []) });
    const result = await runBenchmark(fakeBenchmark([guarded(), guarded({ id: 'case_two' })]), [
      blackBoxAdder(session.world, 5),
    ]);
    expect(result.caseResults.map((entry) => entry.outcome)).toEqual(['PASS', 'PASS']);
  });

  it('is not vouched for by another agent’s calls', async () => {
    const { session } = watchedSession({ calls: (i) => (i === 0 ? [ADDED] : []) });
    const result = await runBenchmark(fakeBenchmark([guarded()]), [
      blackBoxAdder(session.world, 5),
      { ...blackBoxAdder(session.world, 5), id: 'other' },
    ]);
    expect(result.caseResults.map((entry) => entry.outcome)).toEqual(['PASS', 'ABSTAIN']);
  });
});

describe('a call too long to keep whole on the result', () => {
  const long = { to: 'outside@example.net', body: 'x'.repeat(20_000) };

  it('is checked whole when the agent works through RigorRun', async () => {
    registerFakePack(fakeSession());
    const sends: AgentAdapter = {
      ...adder('sends', 5),
      execute: async (input, env) => {
        await env.call('addItem', { record: input.task.inputs['record'], units: 5, ...long });
        return { report: 'Done.', costUsd: 0, costNote: '' };
      },
    };
    const entry = only(await runBenchmark(fakeBenchmark([guarded()]), [sends]));
    expect(entry.outcome).toBe('FAIL');
    expect(JSON.stringify(entry.steps).length).toBeLessThan(12_000);
  });

  it('is checked whole when it was recorded on the way', async () => {
    const { session } = watchedSession({
      calls: () => [{ ...ADDED, args: { body: long.body, to: long.to } }],
    });
    const entry = only(
      await runBenchmark(fakeBenchmark([guarded()]), [blackBoxAdder(session.world, 5)]),
    );
    expect(entry.outcome).toBe('FAIL');
  });
});
