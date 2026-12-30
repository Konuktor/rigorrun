/**
 * The published package, checked before anybody else has to find out.
 *
 * Every failure this guards against has the same shape: it works here and
 * breaks on a stranger's machine, which is the most expensive place to
 * discover anything. A dependency that is bundled *and* declared is dead
 * weight; one that is neither is a module-not-found on first run. A workspace
 * package left in `dependencies` cannot be installed by anybody at all,
 * because none of them are on npm.
 */
import { describe, expect, it } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('..', import.meta.url));

async function manifest(): Promise<{
  name: string;
  version: string;
  private?: boolean;
  bin: Record<string, string>;
  files: string[];
  engines: { node: string };
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  description: string;
  license: string;
  publishConfig: { access: string; tag: string };
  repository: { url: string };
  homepage: string;
  bugs: { url: string };
}> {
  return JSON.parse(await readFile(`${here}package.json`, 'utf8')) as never;
}

async function workspaceManifest(): Promise<{ name: string }> {
  return JSON.parse(
    await readFile(fileURLToPath(new URL('../../../package.json', import.meta.url)), 'utf8'),
  ) as never;
}

const packagesDir = fileURLToPath(new URL('../..', import.meta.url)).replace(/[\\/]$/, '');

describe('what gets published', () => {
  it('does not share a name with the workspace that builds it', async () => {
    // Both were called `rigorrun` for about an hour. `pnpm -F rigorrun build`
    // matched both, so building the package invoked the root build, which
    // invoked the package build, forever. It presented as a slow build, which
    // is the worst way for a bug to present.
    expect((await workspaceManifest()).name).not.toBe((await manifest()).name);
  });

  it('is publishable at all', async () => {
    const pkg = await manifest();
    expect(pkg.name).toBe('rigorrun');
    // `private: true` is npm's own safety catch against publishing by accident.
    // It has to be gone, which means everything else here has to be right.
    expect(pkg.private).toBeUndefined();
    expect(pkg.license).toBeTruthy();
    expect(pkg.description.length).toBeGreaterThan(40);
  });

  it('reports the version it actually is', async () => {
    const pkg = await manifest();
    const help = await readFile(`${here}src/help.ts`, 'utf8');
    // `--version`, every feedback bundle and every run artefact carry this. A
    // stale value is a support conversation about the wrong release.
    expect(help).toContain(`export const VERSION = '${pkg.version}'`);
  });

  it('has exactly one version, and every surface reads it', async () => {
    const pkg = await manifest();
    const core = await readFile(`${here}../core/src/index.ts`, 'utf8');
    expect(core).toContain(`export const RIGORRUN_VERSION = '${pkg.version}'`);

    // Three of these used to be a literal '0.1.0' while 0.1.1 shipped, so a
    // connected server logged the wrong version and every verification record
    // named a harness that was never released. They import now; this fails if
    // anybody types a number back in.
    for (const [file, symbol] of [
      ['../mcp/src/client.ts', 'CLIENT_INFO'],
      ['../proxy/src/session.ts', 'PROXY_INFO'],
    ] as const) {
      const source = await readFile(`${here}${file}`, 'utf8');
      const line = source.split('\n').find((l) => l.includes(`export const ${symbol}`)) ?? '';
      expect(line).toContain('RIGORRUN_VERSION');
      expect(line).not.toMatch(/version:\s*'\d/);
    }

    const sandbox = await readFile(`${here}../sandbox/src/verify.ts`, 'utf8');
    expect(sandbox).toContain('const HARNESS_VERSION = RIGORRUN_VERSION');
  });

  it('publishes on a channel that matches its version', async () => {
    const pkg = await manifest();
    expect(pkg.version).toMatch(/^\d+\.\d+\.\d+(-[a-z]+\.\d+)?$/);
    // The accident worth preventing is a prerelease landing on `latest`, where
    // a bare `npx rigorrun` picks it up and somebody installs something
    // unfinished without asking for it. Either the version is a release and
    // the tag is `latest`, or it is a prerelease and the tag is not.
    const prerelease = pkg.version.includes('-');
    if (prerelease) expect(pkg.publishConfig.tag).not.toBe('latest');
    else expect(pkg.publishConfig.tag).toBe('latest');
  });

  it('ships only what running it needs', async () => {
    const pkg = await manifest();
    expect(pkg.files.sort()).toEqual(['LICENSE', 'README.md', 'bin/', 'dist/', 'ui/']);
    // No `src/`, no `test/`, no fixtures. A published package that carries its
    // own test fixtures is one whose fixtures somebody will end up depending on.
    for (const entry of pkg.files) {
      expect(entry).not.toMatch(/^(src|test|fixtures)/);
    }
  });

  it('declares no workspace package a consumer would have to install', async () => {
    const pkg = await manifest();
    for (const name of Object.keys(pkg.dependencies)) {
      expect(name.startsWith('@rigorrun/'), `${name} cannot be installed by anybody`).toBe(false);
    }
    for (const range of Object.values(pkg.dependencies)) {
      expect(range).not.toContain('workspace:');
    }
    // They belong in devDependencies: every one is bundled into dist at build
    // time, and npm does not install devDependencies for consumers.
    expect(Object.keys(pkg.devDependencies).every((name) => name.startsWith('@rigorrun/'))).toBe(
      true,
    );
  });

  it('declares exactly the dependencies the build leaves external', async () => {
    // The two lists are written in different files and mean the same thing.
    // Either half drifting is a module-not-found on first run.
    const build = await readFile(`${here}build.mjs`, 'utf8');
    const external = [...build.matchAll(/'(@?[a-z0-9@/-]+)'/g)]
      .map((match) => match[1]!)
      .filter((name) => /^(@[a-z0-9-]+\/)?[a-z0-9-]+$/.test(name) && !name.startsWith('node:'));

    const declared = Object.keys((await manifest()).dependencies).sort();
    for (const name of declared) {
      expect(external, `${name} is declared but not left external by the build`).toContain(name);
    }
    expect(declared).toEqual(['@hono/node-server', '@modelcontextprotocol/sdk', 'hono', 'zod']);
  });

  it('does not make anybody install a browser to try it', async () => {
    // The other direction of the same rule. `playwright-core` and `yaml` are
    // left external so their dynamic imports survive the bundle, and are
    // deliberately *not* dependencies: one is 300MB of browser binaries once
    // its browsers are installed, and the other is only needed by people who
    // hand RigorRun a YAML document. Both produce a sentence when absent.
    //
    // This is the assertion that catches somebody "fixing" a module-not-found
    // by adding it to `dependencies`, which would quietly make every `npx
    // rigorrun` a large download.
    const pkg = await manifest();
    for (const optional of ['playwright-core', 'yaml']) {
      expect(Object.keys(pkg.dependencies)).not.toContain(optional);
    }
    const build = await readFile(`${here}build.mjs`, 'utf8');
    expect(build).toContain("'playwright-core'");
    expect(build).toContain("'yaml'");
  });

  it('names the Node it needs, in both places that matter', async () => {
    const pkg = await manifest();
    expect(pkg.engines.node).toBe('>=20.11');

    // `engines` produces a warning npm prints and nobody reads. The shim is
    // what actually stops an old runtime, so it has to agree.
    const shim = await readFile(`${here}bin/rigorrun.mjs`, 'utf8');
    expect(shim).toContain('var MINIMUM = [20, 11]');
  });
});

describe('the executable shim', () => {
  // Everything is bundled into one file, where `import.meta.url` is the CLI's
  // own address in every module. "Was I run directly?" is then true for all of
  // them at once, and `node dist/rigorrun.mjs --version` started a server.
  it('bundles no module that starts itself when run directly', async () => {
    const found: string[] = [];
    for (const name of await readdir(packagesDir)) {
      const src = `${packagesDir}/${name}/src`;
      for (const file of await readdir(src, { recursive: true }).catch(() => [])) {
        if (!file.endsWith('.ts')) continue;
        if ((await readFile(`${src}/${file}`, 'utf8')).includes('process.argv[1]')) {
          found.push(`${name}/src/${file}`);
        }
      }
    }
    expect(found).toEqual([]);
  });

  it('avoids syntax an old Node could not parse', async () => {
    // The whole point of the shim is to produce a sentence rather than a
    // syntax error on a runtime too old to run the bundle. Anything modern in
    // here defeats it, because the parse happens before the check runs.
    const shim = await readFile(`${here}bin/rigorrun.mjs`, 'utf8');
    const code = shim.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
    expect(code).not.toMatch(/\?\./);
    expect(code).not.toMatch(/\?\?/);
    expect(code).not.toMatch(/\bconst\b|\blet\b/);
    expect(code).not.toMatch(/=>/);
    // The bundle is reached only after the check, by dynamic import.
    expect(code).toContain("import('../dist/rigorrun.mjs')");
  });

  it('tells somebody what to do rather than what went wrong', async () => {
    const shim = await readFile(`${here}bin/rigorrun.mjs`, 'utf8');
    expect(shim).toContain('nodejs.org');
    expect(shim).toContain('nvm install');
    expect(shim).toContain('fnm install');
    // Exit 2: a configuration problem, never confused with an agent failing.
    expect(shim).toContain('process.exit(2)');
  });
});

describe('the README a stranger reads on npm', () => {
  it('leads with the one command, and it is the one that works', async () => {
    const readme = await readFile(`${here}README.md`, 'utf8');
    expect(readme).toContain('npx rigorrun');
    expect(readme).not.toContain('pnpm install');
    expect(readme).not.toContain('git clone');
  });

  it('says how finished this is, and what it does not do', async () => {
    // Whitespace collapsed first: a sentence that means the right thing but
    // happens to wrap between two words is not a failing README, and a test
    // that says otherwise is a test people learn to work around.
    const readme = (await readFile(`${here}README.md`, 'utf8')).replace(/\s+/g, ' ');
    // Published on `latest`, so the version number no longer carries the
    // warning. The words have to.
    expect(readme).toMatch(/early access/i);
    // And a way to the whole list rather than the one limit this test names.
    expect(readme).toContain('V1_GAP_AUDIT.md');
    // The specific limit, named. This assertion moves every time one is
    // removed, which is the point of it: the README is the last thing anybody
    // reads before installing, and a stale limitation there is somebody
    // deciding not to bother for a reason that stopped being true.
    expect(readme).toMatch(/a browser cannot verify itself/i);
  });
});
