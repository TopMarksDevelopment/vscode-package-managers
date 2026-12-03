import assert from 'node:assert/strict';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { CargoConfiguration } from '../extension/config';
import { CratesIo } from '../extension/cratesIo';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { CrateLookup } from '../extension/installedPackages';
import { splitLookupKey } from '../extension/lookupKey';
import { checkCrates, planAudits, planLookups } from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import { memoryFiles } from './support/files';

const line = (version: string): string =>
  `${JSON.stringify({ deps: [], features: {}, name: 'mine', vers: version, yanked: false })}\n`;

/**
 * A project that depends on a crate of a registry its configuration names, looked up the way the
 * view does it: the key says which registry, the configuration gives the address for the id, and a
 * client for that index asks for the crate's file and nothing else.
 */
describe('looking a crate up in the registry it names', () => {
  let server: LocalServer;

  before(async () => {
    server = await serve((request, response) => {
      if (request.url === '/index/mi/ne/mine') {
        response.writeHead(200);
        response.end(line('1.0.0') + line('1.2.0') + line('2.0.0'));
      } else if (request.url === '/index/ne/ed/needs') {
        response.writeHead(401, {
          'www-authenticate': 'Cargo login_url="https://login.example.test/"',
        });
        response.end();
      } else {
        response.writeHead(404);
        response.end();
      }
    });
  });

  after(() => server.close());

  it('asks that registry for its crates, anonymously, and the others nothing', async () => {
    server.requests.length = 0;
    const files = memoryFiles({
      '.cargo/config.toml': `[registries.private]\nindex = "sparse+${server.origin}/index/"`,
      'Cargo.lock': [
        'version = 4',
        '[[package]]',
        'name = "app"',
        'version = "0.1.0"',
        'dependencies = ["mine", "needs", "serde"]',
        '[[package]]',
        'name = "mine"',
        'version = "1.0.0"',
        `source = "sparse+${server.origin}/index/"`,
        '[[package]]',
        'name = "needs"',
        'version = "1.0.0"',
        `source = "sparse+${server.origin}/index/"`,
        '[[package]]',
        'name = "serde"',
        'version = "1.0.0"',
        'source = "registry+https://github.com/rust-lang/crates.io-index"',
      ].join('\n'),
      'Cargo.toml': [
        '[package]',
        'name = "app"',
        'version = "0.1.0"',
        '[dependencies]',
        'mine = { version = "1", registry = "private" }',
        'needs = { version = "1", registry = "private" }',
        'serde = "1"',
      ].join('\n'),
    });
    const config = new CargoConfiguration({
      cargoHome: undefined,
      files: { readText: (location) => files.readText(location) },
      relative: (location) => files.displayPath(location),
      trusted: true,
    });
    const { projects } = await discoverProjects(files, config);
    const clients = new Map<string, CratesIo>();
    const lookups = new Map<string, CrateLookup>();
    const keys = planLookups(projects, lookups);

    await checkCrates(
      {
        isCurrent: () => true,
        lookups,
        onProgress: () => undefined,
        signal: new AbortController().signal,
        versions: (key, signal) => {
          const { name, registryId } = splitLookupKey(key);

          if (registryId === undefined) {
            // crates.io is never asked here: a request to it would fail this test.
            return Promise.reject(new Error('crates.io was asked'));
          }

          const base = config.indexBase(registryId);
          const client =
            clients.get(registryId) ??
            new CratesIo(createFetchHttpClient('test/1.0'), {
              api: base ?? '',
              index: base ?? '',
              label: 'the registry `private`',
            });

          clients.set(registryId, client);
          return client.versions(name, signal);
        },
      },
      keys.filter((key) => splitLookupKey(key).registryId !== undefined),
    );

    const packages = buildInstalledPackages(projects, lookups, new Map(), false);
    const mine = packages.find((entry) => entry.id === 'mine');
    const needs = packages.find((entry) => entry.id === 'needs');

    assert.equal(mine?.lookup, 'found');
    assert.equal(mine?.installs[0]?.updateVersion, '2.0.0');
    assert.equal(
      mine?.installs[0]?.lockUpdateVersion,
      '1.2.0',
      'and the lock can still move to this',
    );
    assert.equal(needs?.lookup, 'failed');
    assert.match(needs?.lookupMessage ?? '', /needs a token, which this version does not send/u);
    assert.doesNotMatch(JSON.stringify(packages), /login\.example/u);
    assert.deepEqual(
      server.requests.map((request) => [request.url, request.authorization]).sort(),
      [
        ['/index/config.json', undefined],
        ['/index/mi/ne/mine', undefined],
        ['/index/ne/ed/needs', undefined],
      ],
    );
    assert.deepEqual(planAudits(projects, new Map(), true), [{ name: 'serde', version: '1.0.0' }]);
  });

  it('asks a sparse mirror that replaces crates.io for crates.io’s crates, and OSV about them', async () => {
    server.requests.length = 0;
    const files = memoryFiles({
      '.cargo/config.toml': [
        '[source.crates-io]',
        'replace-with = "mirror"',
        '[source.mirror]',
        `registry = "sparse+${server.origin}/index/"`,
      ].join('\n'),
      'Cargo.lock': [
        'version = 4',
        '[[package]]',
        'name = "app"',
        'version = "0.1.0"',
        'dependencies = ["mine"]',
        '[[package]]',
        'name = "mine"',
        'version = "1.0.0"',
        'source = "registry+https://github.com/rust-lang/crates.io-index"',
      ].join('\n'),
      'Cargo.toml': [
        '[package]',
        'name = "app"',
        'version = "0.1.0"',
        '[dependencies]',
        'mine = "1"',
      ].join('\n'),
    });
    const config = new CargoConfiguration({
      cargoHome: undefined,
      files: { readText: (location) => files.readText(location) },
      relative: (location) => files.displayPath(location),
      trusted: true,
    });
    const { projects } = await discoverProjects(files, config);
    const reference = projects[0]?.packages[0];
    const lookups = new Map<string, CrateLookup>();
    const keys = planLookups(projects, lookups);

    assert.equal(reference?.skippedReason, undefined);
    assert.notEqual(reference?.registryId, undefined);
    assert.equal(config.labelOf(reference?.registryId ?? ''), 'the source `mirror`');

    await checkCrates(
      {
        isCurrent: () => true,
        lookups,
        onProgress: () => undefined,
        signal: new AbortController().signal,
        versions: (key, signal) => {
          const { name, registryId } = splitLookupKey(key);
          const base = registryId === undefined ? undefined : config.indexBase(registryId);

          return base === undefined
            ? Promise.reject(new Error('crates.io was asked'))
            : new CratesIo(createFetchHttpClient('test/1.0'), {
                api: base,
                index: base,
                label: 'the source `mirror`',
              }).versions(name, signal);
        },
      },
      keys,
    );

    const packages = buildInstalledPackages(projects, lookups, new Map(), false);

    assert.equal(packages.find((entry) => entry.id === 'mine')?.lookup, 'found');
    assert.deepEqual(planAudits(projects, new Map(), true), [{ name: 'mine', version: '1.0.0' }]);
  });
});
