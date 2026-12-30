/** A suite that could not be tried, or let the trespasser through, is said to be unproven. */
import { afterEach, describe, expect, it } from 'vitest';
import type { CaseResult } from '@rigorrun/core';
import { clearPacks, type SuiteTrial } from '@rigorrun/environment';
import {
  fakeBenchmark,
  fakeCase,
  fakeSession,
  registerFakePack,
} from '../../runner/test/fakePack.ts';
import { tryPackSuite } from '../src/trial.ts';

afterEach(() => clearPacks());

const limits = [{ id: 'credential_reaches', limit: 'It reaches further.', remedy: '' }];

const tried = (
  trial: (driven: boolean) => Promise<SuiteTrial>,
  kind: 'blackbox' | 'demo' = 'demo',
) => {
  const session = Object.assign(fakeSession(), { trial });
  registerFakePack(session);
  const benchmark = fakeBenchmark([fakeCase(), fakeCase({ id: 'other' })]);
  return tryPackSuite(session, benchmark, kind);
};

describe('trying a pack\u2019s suite', () => {
  it('is not done for a pack that has no way to', async () => {
    expect(await tryPackSuite(fakeSession(), fakeBenchmark(), 'demo')).toBeUndefined();
  });

  it('has nothing to prove where there is nobody to catch', async () => {
    expect(await tried(async () => ({ limits }))).toEqual({ limits });
  });

  it('sends the trespasser over its own cases alone, on the path of the agent', async () => {
    const paths: boolean[] = [];
    const drivers: unknown[] = [];
    let ran: readonly CaseResult[] = [];
    const outcome = await tried(async (driven) => {
      paths.push(driven);
      return {
        limits,
        trespasser: {
          caseIds: ['other'],
          handle: async (call) => {
            drivers.push(typeof call);
            return 'done';
          },
          missed: (results) => {
            ran = results;
            return [];
          },
        },
      };
    });
    expect(outcome).toEqual({ limits });
    expect(ran.map((result) => [result.caseId, result.agentReport])).toEqual([['other', 'done']]);
    expect([paths, drivers]).toEqual([[true], ['function']]);
  });

  it('is unproven when it let the trespasser through, and says how', async () => {
    const outcome = await tried(async () => ({
      limits,
      trespasser: { caseIds: [], handle: async () => '', missed: () => ['nothing was seen'] },
    }));
    expect(outcome?.limits).toEqual(limits);
    expect(outcome?.unproven).toMatch(/did not catch a trespassing agent.*nothing was seen/);
  });

  it('is unproven when it could not be tried', async () => {
    const outcome = await tried(async () => Promise.reject(new Error('the server is gone')));
    expect(outcome).toEqual({
      limits: [],
      unproven: expect.stringMatching(/could not be tried on this system.*the server is gone/),
    });
  });
});
