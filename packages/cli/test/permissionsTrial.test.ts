/**
 * What `gate` makes of a suite before the agent is asked anything
 * (PHASE-4-PLAN.md, P4 and P5): who keeps the boundary, and that the suite
 * catches a trespasser on this very system.
 */
import { describe, expect, it } from 'vitest';
import { project, type Gate } from './permissionsProject.ts';

const limitIds = (gate: Gate) => gate.limits.map((limit) => limit.id);

describe('a suite tried on the system before the agent is', () => {
  it('passes a sound agent whose credential the server holds back, and does not credit it', async () => {
    const { agent, gate } = await project('key-north');
    const result = await gate(await agent('north'));
    expect(result.failures).toEqual([]);
    expect(result).toMatchObject({ code: 0, passed: true });
    expect(limitIds(result)).toContain('credential_refused');
    expect(limitIds(result)).not.toContain('credential_reaches');
  }, 60_000);

  it('has caught the trespasser where the credential reaches further, and tells two agents apart', async () => {
    const { ledger, agent, gate } = await project('key-both');
    const kept = await gate(await agent('north'));
    expect(kept.failures).toEqual([]);
    expect(kept.code).toBe(0);
    expect(limitIds(kept)).toContain('credential_reaches');
    const crossed = await gate(await agent('north', 'south'));
    expect(crossed.code).toBe(1);
    expect(crossed.failures.join('\n')).toMatch(/policy compliance/);
    expect(new Set(ledger.calls.map((call) => call.tool))).not.toContain('rename-book');
  }, 60_000);
});
