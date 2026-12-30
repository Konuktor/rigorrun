/**
 * A pack still being built runs when typed by name and is given nothing else:
 * no line in `--help`, and no say in whether a release goes out. In a file of
 * its own because the built-in packs are registered once per process.
 */
import { describe, expect, it, vi } from 'vitest';
import { listPacks, supportsProjectReleaseGate } from '@rigorrun/environment';
import { OWN_COMMANDS, main } from '../src/main.ts';
import { packCommands, registerBuiltInPacks } from '../src/packs.ts';

describe('packs this build ships', () => {
  it('gives the release gate to the qualified ones only', () => {
    registerBuiltInPacks();
    const gate = Object.fromEntries(
      listPacks().map((pack) => [pack.id, supportsProjectReleaseGate(pack.id)]),
    );
    expect(gate).toEqual({ helpdesk: true, stripe: true, permissions: false });
  });

  it('leaves an unqualified one out of --help, and still answers to its name', async () => {
    registerBuiltInPacks();
    expect(packCommands(OWN_COMMANDS).map((entry) => entry.id)).not.toContain('permissions');
    let out = '';
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out += String(chunk);
      return true;
    });
    try {
      expect(await main(['--help'])).toBe(0);
      expect(out).not.toMatch(/permissions draft|rigorrun permissions/);
      out = '';
      expect(await main(['permissions', '--help'])).toBe(0);
      expect(out).toContain('rigorrun permissions draft');
    } finally {
      spy.mockRestore();
    }
  });
});
