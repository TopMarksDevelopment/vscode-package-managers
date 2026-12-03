import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { HttpClient } from '../../../../src/family/extension/http';
import type { PackageLookup } from '../extension/lookups';
import { checkPackages, planLookups, pruneLookups } from '../extension/packageChecks';
import type { CheckRun } from '../extension/packageChecks';
import { RepositoryClients } from '../extension/composerRepository';
import { Credentials } from '../extension/credentials';
import { Packagist } from '../extension/packagist';
import { dependency, locked, projectOf } from './support/projects';
import { composerRepository, sourcesOf } from './support/sources';

/** The route of a project that declares nothing, which is Packagist and nothing else. */
const PACKAGIST_ONLY = ['packagist', 'ignored 0'].join('\n');
const FIXTURES = path.join(__dirname, 'fixtures', 'packagist');
const fixture = (name: string): unknown =>
  JSON.parse(readFileSync(path.join(FIXTURES, name), 'utf8')) as unknown;

type Answer = { readonly body?: unknown; readonly status?: number };

function network(answer: (url: string) => Answer): {
  readonly http: HttpClient;
  readonly urls: string[];
} {
  const urls: string[] = [];
  const http: HttpClient = (url) => {
    urls.push(url);
    const { body, status = 200 } = answer(url);
    return Promise.resolve({ json: () => Promise.resolve(body), status });
  };

  return { http, urls };
}

/** What Packagist serves for a package that has one release, unless a test says otherwise. */
function metadataFor(url: string): Answer {
  const name = /\/p2\/(.+)\.json$/u.exec(url)?.[1] ?? '';

  return { body: { packages: { [name]: [{ version: '1.0.0' }, { version: '1.1.0' }] } } };
}

const isAdvisories = (url: string): boolean => url.includes('/api/security-advisories/');

function run(
  http: HttpClient,
  projects: CheckRun['projects'],
  overrides: Partial<CheckRun> = {},
): CheckRun & { readonly progress: { count: number } } {
  const progress = { count: 0 };
  const packagist = new Packagist(http);
  const repositories = new RepositoryClients(http);

  return {
    ask: (_project, step, name, signal) =>
      step.kind === 'packagist'
        ? packagist.findReleases(name, signal)
        : repositories.lookUp(step.url, Credentials.none, name, signal),
    isCurrent: () => true,
    lookups: new Map<string, PackageLookup>(),
    onProgress: () => {
      progress.count += 1;
    },
    packagist,
    progress,
    projects,
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe('planLookups', () => {
  it('records what needs no network and returns the packages to ask, with where', () => {
    const projects = [
      projectOf('app', [locked('a/ask', '1.0.0'), dependency('a/local', { local: true })]),
      projectOf('off', [locked('a/off', '1.0.0')], { packagistDisabled: true }),
    ];
    const lookups = new Map<string, PackageLookup>();
    const pending = planLookups(projects, lookups, sourcesOf({ off: { 'packagist.org': false } }));

    assert.deepEqual(
      pending.map((entry) => [entry.name, entry.projectUri]),
      [['a/ask', 'file:///app/composer.json']],
    );
    assert.deepEqual(
      [...lookups].map(([name, lookup]) => [name, lookup.status]),
      [
        ['a/local', 'skipped'],
        ['a/off', 'skipped'],
      ],
    );
  });

  it('keeps a package already found, and asks again about one that was not', () => {
    const projects = [projectOf('app', [locked('a/found', '1.0.0'), locked('a/gone', '1.0.0')])];
    const lookups = new Map<string, PackageLookup>([
      ['a/found', { releases: [], routeKey: PACKAGIST_ONLY, status: 'found' }],
      ['a/gone', { releases: [], status: 'notFound' }],
    ]);

    assert.deepEqual(
      planLookups(projects, lookups).map((entry) => entry.name),
      ['a/gone'],
    );
    assert.equal(lookups.get('a/found')?.status, 'found');
  });

  it('replaces a stale lookup when a package turns out to be skipped now', () => {
    const projects = [projectOf('app', [dependency('a/x', { local: true })])];
    const lookups = new Map<string, PackageLookup>([['a/x', { releases: [], status: 'found' }]]);

    assert.deepEqual(planLookups(projects, lookups), []);
    assert.equal(lookups.get('a/x')?.status, 'skipped');
  });
});

describe('pruneLookups', () => {
  it('forgets packages no project declares any more', () => {
    const lookups = new Map<string, PackageLookup>([
      ['a/kept', { releases: [], status: 'found' }],
      ['a/dropped', { releases: [], status: 'found' }],
    ]);

    pruneLookups([projectOf('app', [locked('a/kept', '1.0.0')])], lookups);

    assert.deepEqual([...lookups.keys()], ['a/kept']);
  });
});

describe('checkPackages', () => {
  it('finds each package and attaches the advisories Packagist has for the ones it knows', async () => {
    const { http } = network((url) =>
      isAdvisories(url)
        ? { body: fixture('advisories.json') }
        : url.endsWith('/psr/log.json')
          ? { body: fixture('psr-log.p2.json') }
          : metadataFor(url),
    );
    const projects = [
      projectOf('app', [locked('psr/log', '3.0.2'), locked('monolog/monolog', '1.9.0')]),
    ];
    const current = run(http, projects);

    await checkPackages(current, planLookups(projects, current.lookups));

    const psr = current.lookups.get('psr/log');
    const monolog = current.lookups.get('monolog/monolog');

    assert.equal(psr?.status, 'found');
    assert.equal(psr?.releases.length, 12);
    assert.deepEqual(psr?.advisories, []);
    assert.equal(monolog?.status, 'found');
    assert.deepEqual(
      monolog?.advisories?.map((entry) => entry.id),
      ['PKSA-dmw8-jd8k-q3c6'],
    );
    assert.ok(current.progress.count >= 3);
  });

  it('sends only packages Packagist knows and a lockfile pins, in one advisory request', async () => {
    const { http, urls } = network((url) =>
      isAdvisories(url)
        ? { body: { advisories: [] } }
        : url.includes('acme/private')
          ? { status: 404 }
          : metadataFor(url),
    );
    const projects = [
      projectOf('app', [
        locked('a/known', '1.0.0'),
        locked('acme/private', '1.0.0'),
        dependency('a/unlocked'),
      ]),
    ];
    const current = run(http, projects);

    await checkPackages(current, planLookups(projects, current.lookups));

    const advisoryRequests = urls.filter(isAdvisories);

    assert.equal(advisoryRequests.length, 1);
    assert.match(advisoryRequests[0] ?? '', /packages\[\]=a%2Fknown$/u);
    assert.equal(current.lookups.get('acme/private')?.status, 'notFound');
    assert.equal(current.lookups.get('acme/private')?.advisories, undefined);
  });

  it('asks again about a package already found when its route has changed, and not otherwise', () => {
    const projects = [projectOf('app', [locked('a/x', '1.0.0')])];
    const same = new Map<string, PackageLookup>();
    const different = new Map<string, PackageLookup>();

    planLookups(projects, same).forEach(() => undefined);
    same.set('a/x', { releases: [], routeKey: PACKAGIST_ONLY, status: 'found' });
    different.set('a/x', { releases: [], routeKey: 'something else', status: 'found' });

    assert.deepEqual(planLookups(projects, same), []);
    assert.deepEqual(
      planLookups(projects, different).map((entry) => entry.name),
      ['a/x'],
    );
    // A workspace that is later trusted gets the repositories it declares applied, so it asks again.
    assert.deepEqual(
      planLookups(
        projects,
        same,
        sourcesOf({ app: { r: composerRepository('https://r.test') } }),
      ).map((entry) => entry.name),
      ['a/x'],
    );
  });

  it('tells a missing package from one that may live in a repository it cannot read, and from a failure', async () => {
    const { http } = network((url) =>
      url.includes('a/gone') || url.includes('a/maybe')
        ? { status: 404 }
        : url.includes('a/down')
          ? { status: 503 }
          : metadataFor(url),
    );
    const projects = [
      projectOf('app', [locked('a/gone', '1.0.0'), locked('a/down', '1.0.0')]),
      projectOf('mixed', [locked('a/maybe', '1.0.0')]),
    ];
    const current = run(http, projects);

    await checkPackages(
      current,
      planLookups(
        projects,
        current.lookups,
        sourcesOf({ mixed: [{ type: 'vcs', url: 'https://x.test' }] }),
      ),
    );

    assert.equal(current.lookups.get('a/gone')?.status, 'notFound');
    assert.equal(current.lookups.get('a/maybe')?.status, 'skipped');
    assert.equal(current.lookups.get('a/down')?.status, 'failed');
    assert.match(current.lookups.get('a/down')?.message ?? '', /answered 503 for a\/down/u);
  });

  it('leaves the packages of a failed advisory request unchecked, and clears the others', async () => {
    const names = Array.from({ length: 60 }, (_, index) => `bulk/p${String(index)}`);
    const { http, urls } = network((url) =>
      isAdvisories(url)
        ? url.includes('packages[]=bulk%2Fp0&')
          ? { body: { advisories: [] } }
          : { status: 503 }
        : metadataFor(url),
    );
    const projects = [
      projectOf(
        'app',
        names.map((name) => locked(name, '1.0.0')),
      ),
    ];
    const current = run(http, projects);

    await checkPackages(current, planLookups(projects, current.lookups));

    assert.equal(urls.filter(isAdvisories).length, 2);

    for (const [index, name] of names.entries()) {
      const lookup = current.lookups.get(name);

      if (index < 50) {
        assert.deepEqual(lookup?.advisories, [], name);
        assert.equal(lookup?.auditError, undefined, name);
      } else {
        assert.equal(lookup?.advisories, undefined, name);
        assert.match(lookup?.auditError ?? '', /answered 503 for the security advisories/u, name);
      }
    }
  });

  it('records nothing for a run a newer refresh has superseded', async () => {
    const { http } = network(() => ({ body: { advisories: [] } }));
    const projects = [projectOf('app', [locked('a/x', '1.0.0')])];
    const current = run(http, projects, { isCurrent: () => false });

    await checkPackages(current, planLookups(projects, current.lookups));

    assert.equal(current.lookups.size, 0);
    assert.equal(current.progress.count, 0);
  });

  it('rejects with an abort, and records no failure, when it is cancelled', async () => {
    const controller = new AbortController();
    const { http } = network(() => {
      controller.abort();
      return metadataFor('/p2/a/x.json');
    });
    const projects = [projectOf('app', [locked('a/x', '1.0.0')])];
    const current = run(http, projects, { signal: controller.signal });

    await assert.rejects(
      checkPackages(current, planLookups(projects, current.lookups)),
      (error: Error) => error.name === 'AbortError',
    );
    assert.equal(current.lookups.size, 0);
  });

  it('asks about nothing and fetches no advisories when there is nothing to ask', async () => {
    const { http, urls } = network(() => ({ body: {} }));
    const projects = [projectOf('app', [dependency('a/local', { local: true })])];
    const current = run(http, projects);

    await checkPackages(current, planLookups(projects, current.lookups));

    assert.deepEqual(urls, []);
  });
});
