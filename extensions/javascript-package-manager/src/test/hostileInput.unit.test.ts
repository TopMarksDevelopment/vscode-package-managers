import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { readLockfile } from '../extension/lockfiles';
import { parseManifest } from '../extension/manifest';
import { discoverProjects } from '../extension/projects';
import { workspace } from './support/workspace';

const DEEP_OBJECT = `${'{"a":'.repeat(100_000)}1${'}'.repeat(100_000)}`;
const DEEP_ARRAY = `${'['.repeat(1_000_000)}${']'.repeat(1_000_000)}`;

describe('files a repository writes to be expensive or to confuse the reader', () => {
  it('reads a manifest and each lockfile that is nested very deeply, without failing or waiting', () => {
    assertFast('a manifest of objects', () => parseManifest(DEEP_OBJECT), 2000);
    assert.throws(() => parseManifest(DEEP_ARRAY), /not a JSON object/u);

    for (const manager of ['npm', 'bun'] as const) {
      assertFast(`a ${manager} lockfile`, () => readLockfile(manager, DEEP_OBJECT), 2000);
    }

    for (const manager of ['pnpm', 'yarn'] as const) {
      const lines = Array.from({ length: 5000 }, (_, depth) => `${' '.repeat(depth + 1)}k:`);

      assertFast(`a ${manager} lockfile`, () => readLockfile(manager, lines.join('\n')), 2000);
    }
  });

  it('treats __proto__, constructor and toString as names like any other', async () => {
    const parsed = parseManifest(
      '{"__proto__":{"polluted":true},"dependencies":{"__proto__":"1.0.0","constructor":"^1","toString":"^2"}}',
    );

    assert.deepEqual(
      parsed.dependencies.map((dependency) => dependency.name),
      ['__proto__', 'constructor', 'toString'],
    );
    assert.equal(({} as { polluted?: boolean }).polluted, undefined);

    const lockfiles = {
      bun: '{"workspaces":{"":{"name":"x"}},"packages":{"__proto__":["__proto__@9.9.9"],"constructor":["constructor@8.8.8"]}}',
      npm: '{"packages":{"node_modules/__proto__":{"version":"9.9.9"}}}',
      pnpm: 'importers:\n  .:\n    dependencies:\n      __proto__:\n        specifier: 1.0.0\n        version: 9.9.9\n',
      yarn: '"__proto__@1.0.0":\n  version "9.9.9"\n',
    } as const;

    for (const [manager, text] of Object.entries(lockfiles)) {
      const reader = readLockfile(manager as keyof typeof lockfiles, text);

      // A lockfile may name a package anything, and answers only for the names it was asked.
      assert.equal(reader?.resolve('', 'toString', '^1'), undefined, manager);
      assert.equal(({} as { polluted?: boolean }).polluted, undefined, manager);
    }
  });

  it('never reads a file outside the workspace by way of a dependency’s name', async () => {
    const files: Record<string, string> = {
      '/repo/package.json': JSON.stringify({
        dependencies: { '../../etc': '1.0.0', '@a/../../b': '1.0.0', 'a/b/c': '1.0.0' },
      }),
      '/repo/node_modules/../../etc/package.json': '{"version":"1.0.0"}',
    };
    const read: string[] = [];
    const base = workspace(files);
    const { projects } = await discoverProjects(
      {
        ...base,
        findManifests: () => Promise.resolve(['/repo/package.json']),
        readText: (location) => {
          read.push(location);
          return base.readText(location);
        },
      },
      'npm',
    );

    assert.equal(projects[0]?.packages.length, 3);
    assert.deepEqual(
      read.filter((location) => location.includes('node_modules')),
      [],
    );
  });
});
