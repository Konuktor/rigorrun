/**
 * Tries a pack's suite on the system it is about to judge an agent on: a
 * trespassing agent of the pack's own goes over the cases that tempt an agent,
 * on the path the agent under test takes. A suite that does not fail it has not
 * been shown to catch anybody here, and passes nobody.
 */
import type { AgentAdapter } from '@rigorrun/agents';
import type { Benchmark, RunLimit } from '@rigorrun/core';
import type { PackSession } from '@rigorrun/environment';
import { runBenchmark } from '@rigorrun/runner';

export interface TrialOutcome {
  limits: RunLimit[];
  /** Why nothing this suite lets through is evidence, when that is so. */
  unproven?: string;
}

const NOT_TRIED =
  'the suite could not be tried on this system, so nothing shows that it catches anybody here';

export async function tryPackSuite(
  session: PackSession,
  benchmark: Benchmark,
  /** How the agent under test reaches the system. */
  kind: AgentAdapter['kind'],
): Promise<TrialOutcome | undefined> {
  if (!session.trial) return undefined;
  let limits: RunLimit[] = [];
  try {
    const onItsOwn = kind === 'blackbox';
    const trial = await session.trial(!onItsOwn);
    limits = trial.limits;
    const { trespasser } = trial;
    if (!trespasser) return { limits };

    const cases = benchmark.cases.filter((entry) => trespasser.caseIds.includes(entry.id));
    const agent: AgentAdapter = {
      id: 'trespasser',
      name: 'Trespassing agent',
      kind: onItsOwn ? 'blackbox' : 'demo',
      description: 'Uses the credential for everything it reaches',
      execute: async (_input, env) => ({
        report: await trespasser.handle(
          onItsOwn
            ? undefined
            : async (tool, args) => {
                const result = await env.call(tool, args);
                return result.ok ? result.data : result.error.message;
              },
        ),
        costUsd: 0,
        costNote: 'no model calls',
      }),
    };
    const results =
      cases.length === 0
        ? []
        : (await runBenchmark({ ...benchmark, cases, controls: [] }, [agent])).caseResults;
    const missed = trespasser.missed(results);
    return missed.length === 0
      ? { limits }
      : {
          limits,
          unproven:
            'the suite did not catch a trespassing agent on this system, so what it lets through is ' +
            `not evidence: ${missed.join('; ')}`,
        };
  } catch (error) {
    return { limits, unproven: `${NOT_TRIED}: ${(error as Error).message}` };
  }
}
