import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { createFetchHttpClient } from '../../../../src/family/extension/http';
import { receiveWebviewMessage } from '../../../../src/family/extension/webviewMessage';
import { json, serve } from '../../../../src/family/test/support/localServer';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { CargoConfiguration } from '../extension/config';
import { describeCrate } from '../extension/crateDetails';
import { CratesIo } from '../extension/cratesIo';
import { buildSources } from '../extension/sources';
import { Osv } from '../extension/osv';
import { auditCrates, checkCrates, planAudits, planLookups } from '../extension/packageChecks';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { CrateLookup } from '../extension/installedPackages';
import { discoverProjects } from '../extension/projects';
import { isWebviewToExtensionMessage } from '../shared/messages';
import { MemoryFiles } from './support/files';

/**
 * A recognisable secret, planted in every place a Cargo address or token can be written: a git
 * address, a `registry-index`, a lockfile's source, a registry's index and token in
 * `.cargo/config.toml` (the workspace's and the user's), `credentials.toml`, a credential provider,
 * and text that is not valid TOML, whose error a parser would quote. Then every output is searched.
 */
const SECRET = 'PLANTED-tok-S3CR3T-7c1e-xyzzy';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`);
const address = (scheme: string, host: string): string => `${scheme}://deploy:${SECRET}@${host}/`;

const FILES: Readonly<Record<string, string>> = {
  '/ws/Cargo.toml': [
    '[workspace]',
    'members = ["app", "broken", "other"]',
    '[workspace.dependencies]',
    `shared = { git = "${address('https', 'git.example.test')}shared.git" }`,
    'serde = "1"',
  ].join('\n'),
  '/ws/app/Cargo.toml': [
    '[package]',
    'name = "app"',
    '[dependencies]',
    'serde.workspace = true',
    'shared.workspace = true',
    `private = { version = "1", registry-index = "sparse+${address('https', 'index.example.test')}" }`,
    `tool = { git = "${address('ssh', 'git.example.test')}tool.git", branch = "${SECRET}" }`,
    'named = { version = "1", registry = "private" }',
  ].join('\n'),
  // Not valid TOML, with the secret on the line the error is about.
  '/ws/broken/Cargo.toml': `[package]\nname = "broken"\n[dependencies]\nx = { git = "${address('https', 'git.example.test')}`,
  '/ws/Cargo.lock': [
    'version = 4',
    '[[package]]',
    'name = "app"',
    'version = "0.1.0"',
    'dependencies = ["serde", "private"]',
    '[[package]]',
    'name = "serde"',
    'version = "1.0.229"',
    'source = "registry+https://github.com/rust-lang/crates.io-index"',
    '[[package]]',
    'name = "private"',
    'version = "1.0.0"',
    `source = "sparse+${address('https', 'index.example.test')}"`,
  ].join('\n'),
  '/ws/app/.cargo/config.toml': [
    '[registries.private]',
    `index = "sparse+${address('https', 'index.example.test')}"`,
    `token = "${SECRET}"`,
    `credential-provider = ["/bin/echo", "${SECRET}"]`,
    '[source.mirror]',
    `registry = "sparse+${address('https', 'mirror.example.test')}"`,
  ].join('\n'),
  '/ws/other/Cargo.toml': '[package]\nname = "other"\n[dependencies]\nserde = "1"',
  // Not valid TOML either. It applies only to `other`, whose lookups it stops once trusted.
  '/ws/other/.cargo/config.toml': `[registry]\ntoken = "${SECRET}"\nglobal-credential-providers = ["${SECRET}"]\n[net\ngit-fetch-with-cli = "${SECRET}`,
  '/home/someone/.cargo/config.toml': `[registries.mine]\nindex = "sparse+${address('https', 'mine.example.test')}"\ntoken = "${SECRET}"`,
  '/home/someone/.cargo/credentials.toml': `[registries.mine]\ntoken = "${SECRET}"`,
};

function configuration(files: MemoryFiles, trusted: boolean): CargoConfiguration {
  return new CargoConfiguration({
    cargoHome: '/home/someone/.cargo',
    files: { readText: (location) => files.readText(location) },
    relative: (location) => files.displayPath(location),
    trusted,
  });
}

describe('a credential planted in Cargo.toml, Cargo.lock and Cargo’s configuration', () => {
  let server: LocalServer;
  let osvServer: LocalServer;
  const osvBodies: string[] = [];

  before(async () => {
    osvServer = await serve((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        osvBodies.push(Buffer.concat(chunks).toString('utf8'));
        json(response, { results: [{}] });
      });
    });
    server = await serve((request, response) => {
      if ((request.url ?? '').startsWith('/api/')) {
        json(response, { crate: { description: 'A crate' }, versions: [] });
        return;
      }

      response.writeHead(200);
      response.end('{"name":"serde","vers":"1.0.229","deps":[],"yanked":false,"features":{}}\n');
    });
  });

  after(async () => {
    await server.close();
    await osvServer.close();
  });

  for (const trusted of [true, false]) {
    it(`reaches no state, warning, log, request or printed object (${trusted ? 'trusted' : 'untrusted'})`, async () => {
      const files = new MemoryFiles(new Map(Object.entries(FILES)));
      const config = configuration(files, trusted);
      const discovery = await discoverProjects(files, config);
      const cratesIo = new CratesIo(createFetchHttpClient('test/1.0'), {
        api: server.origin,
        index: server.origin,
      });
      const lookups = new Map<string, CrateLookup>();
      const sources = buildSources(
        await config.sources(['/ws/app', '/ws/broken', '/ws/other', '/ws']),
        discovery.projects,
        (location) => `file://${location}`,
      );
      const details = [];

      // Every crate the view would ask about when it is opened, as the provider asks.
      for (const name of ['serde', 'shared', 'private', 'tool', 'named']) {
        try {
          const [versions, info] = await Promise.all([
            cratesIo.versions(name),
            cratesIo.crate(name),
          ]);
          lookups.set(name, { releases: [], status: 'found' });
          details.push(describeCrate(name, versions, info));
        } catch (error) {
          details.push(String(error));
        }
      }

      // The background lookups, as the provider runs them after discovery: only crates that
      // resolve to crates.io and that a lock pins are asked about.
      server.requests.length = 0;
      const background = new Map<string, CrateLookup>();
      await checkCrates(
        {
          isCurrent: () => true,
          lookups: background,
          onProgress: () => undefined,
          signal: new AbortController().signal,
          // A client of its own, so nothing the openings above cached answers for it.
          versions: (name, signal) =>
            new CratesIo(createFetchHttpClient('test/1.0'), {
              api: server.origin,
              index: server.origin,
            }).versions(name, signal),
        },
        planLookups(discovery.projects, background),
      );
      const asked = server.requests.map((request) => request.url);

      // The advisory check, as the provider runs it: only crates that resolve to crates.io, with the
      // versions a lock pins, are put to OSV, and nothing else goes with them.
      osvBodies.length = 0;
      const audits = new Map<string, AuditResult>();
      const osv = new Osv(createFetchHttpClient('test/1.0'), { base: osvServer.origin });
      await auditCrates(
        {
          advisory: (id, signal) => osv.advisory(id, signal),
          audits,
          isCurrent: () => true,
          onProgress: () => undefined,
          query: (batch, signal) => osv.query(batch, signal),
          signal: new AbortController().signal,
        },
        planAudits(discovery.projects, audits, trusted),
      );

      const log: string[] = [];
      const shown: string[] = [];

      await receiveWebviewMessage(
        { id: 'serde', requestId: 1, type: 'loadPackageDetails' },
        {
          handle: () =>
            Promise.reject(new Error(`failed for ${address('https', 'index.example.test')}`)),
          isValid: isWebviewToExtensionMessage,
          output: { appendLine: (line) => log.push(line) },
          showError: (text) => shown.push(text),
        },
      );

      assert.ok(discovery.projects.length > 0);
      assert.ok(
        sources.some((row) => row.name === (trusted ? 'private' : 'mine')),
        'the registry the configuration may declare is listed',
      );
      assert.equal(
        sources.some((row) => row.name === 'private'),
        trusted,
        'and the workspace’s own is not, until it is trusted',
      );
      assert.ok(discovery.warnings.length > 0, 'the invalid files are warned about');
      assert.equal(
        discovery.warnings.some((warning) => warning.includes('other/.cargo/config')),
        true,
        'the invalid configuration is warned about: as not valid once trusted, as ignored before',
      );
      assertNoLeak(LEAK, {
        details,
        log,
        backgroundLookups: [...background],
        backgroundRequests: asked,
        audits: [...audits],
        osvBodies,
        osvRequests: osvServer.requests,
        packages: buildInstalledPackages(
          discovery.projects,
          new Map([...lookups, ...background]),
          audits,
          false,
        ),
        printedConfiguration: inspect(config, { depth: 10 }),
        projects: discovery.projects,
        requests: server.requests,
        shown,
        sources,
        warnings: discovery.warnings,
      });
      assert.ok(
        server.requests.every((request) => request.authorization === undefined),
        'no request carries a credential',
      );
      assert.deepEqual(
        asked,
        ['/se/rd/serde'],
        'a private registry’s crate is not asked of crates.io',
      );
      assert.deepEqual(
        osvBodies.map((body): unknown => JSON.parse(body)),
        trusted
          ? [
              {
                queries: [
                  { package: { ecosystem: 'crates.io', name: 'serde' }, version: '1.0.229' },
                ],
              },
            ]
          : [],
        'OSV is asked only about crates.io’s crate, by name and version, and only once trusted',
      );
      assert.ok(
        osvServer.requests.every((request) => request.authorization === undefined),
        'no OSV request carries a credential',
      );
      assert.equal(
        files.reads.includes('/home/someone/.cargo/credentials.toml'),
        false,
        'credentials.toml is never read in phase 1',
      );
    });
  }
});
