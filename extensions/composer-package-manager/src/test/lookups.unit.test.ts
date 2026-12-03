import assert from 'node:assert/strict';

import { RepositoryError, UnsupportedRepositoryError } from '../extension/composerRepository';
import {
  failedLookup,
  namesToAudit,
  NOT_ON_PACKAGIST,
  planLookup,
  resolveRoute,
  routeWarnings,
  withAdvisories,
  withAuditError,
} from '../extension/lookups';
import type { AskRepository, PackageLookup } from '../extension/lookups';
import type { PackageRelease } from '../extension/packagist';
import { dependency, locked, projectOf } from './support/projects';
import { composerRepository, sourcesOf } from './support/sources';

const found: PackageLookup = { onPackagist: true, releases: [], status: 'found' };
const none = sourcesOf({});

const release = (version: string): PackageRelease => ({
  keywords: [],
  license: [],
  requirements: [],
  version,
});

describe('planLookup', () => {
  it('asks Packagist about a package a project with Packagist on declares', () => {
    const plan = planLookup('psr/log', [projectOf('app', [locked('psr/log', '3.0.2')])], none);

    assert.equal(plan.kind, 'ask');
    assert.deepEqual(plan.kind === 'ask' && plan.route.steps, [{ kind: 'packagist' }]);
  });

  it('skips a package that is only ever a local path, and says why', () => {
    const plan = planLookup(
      'acme/local',
      [projectOf('app', [dependency('acme/local', { local: true })])],
      none,
    );

    assert.equal(plan.kind, 'skip');
    assert.equal(plan.kind === 'skip' && plan.lookup.status, 'skipped');
    assert.match(plan.kind === 'skip' ? (plan.lookup.message ?? '') : '', /local path/u);
  });

  it('does not ask Packagist for a package the project’s own entry for it excludes', () => {
    const plan = planLookup(
      'acme/x',
      [projectOf('app', [locked('acme/x', '1.0.0')])],
      sourcesOf({
        app: {
          'packagist.org': composerRepository('https://repo.packagist.org', {
            exclude: ['acme/*'],
          }),
          one: { type: 'vcs', url: 'https://github.com/acme/x' },
        },
      }),
    );

    assert.equal(plan.kind, 'skip');
    assert.equal(plan.kind === 'skip' && plan.lookup.status, 'skipped');
    assert.doesNotMatch(plan.kind === 'skip' ? (plan.lookup.message ?? '') : '', /Packagist/u);
  });

  it('skips a package declared only where Packagist is switched off and nothing else applies', () => {
    const plan = planLookup(
      'acme/x',
      [projectOf('app', [locked('acme/x', '1.0.0')], { packagistDisabled: true })],
      sourcesOf({ app: { 'packagist.org': false } }),
    );

    assert.equal(plan.kind, 'skip');
    assert.match(
      plan.kind === 'skip' ? (plan.lookup.message ?? '') : '',
      /Packagist is switched off/u,
    );
  });

  it('routes it through the first project that declares it, using that project’s repositories', () => {
    const projects = [
      projectOf('a', [locked('acme/x', '1.0.0')]),
      projectOf('b', [locked('acme/x', '1.1.0')]),
    ];
    const plan = planLookup(
      'acme/x',
      projects,
      sourcesOf({ a: { mine: composerRepository('https://a.test') }, b: {} }),
    );

    assert.equal(plan.kind === 'ask' && plan.project.name, 'a');
    assert.deepEqual(plan.kind === 'ask' && plan.route.steps.map((step) => step.kind), [
      'repository',
      'packagist',
    ]);
  });

  it('does not route through a project where the package is a local path', () => {
    const projects = [
      projectOf('a', [dependency('acme/x', { local: true })]),
      projectOf('b', [locked('acme/x', '1.1.0')]),
    ];
    const plan = planLookup('acme/x', projects, sourcesOf({ b: {} }));

    assert.equal(plan.kind === 'ask' && plan.project.name, 'b');
  });

  it('skips, with no network, when every repository on the route is one it cannot ask', () => {
    const plan = planLookup(
      'acme/x',
      [projectOf('app', [locked('acme/x', '1.0.0')])],
      sourcesOf({ app: { 'packagist.org': false, r: { type: 'vcs', url: 'https://x.test' } } }),
    );

    assert.equal(plan.kind, 'skip');
    assert.equal(plan.kind === 'skip' && plan.lookup.status, 'skipped');
    assert.match(
      plan.kind === 'skip' ? (plan.lookup.message ?? '') : '',
      /vcs repositories cannot be queried/u,
    );
  });
});

describe('routeWarnings', () => {
  const projects = [
    projectOf('app', [locked('acme/x', '1.0.0'), locked('acme/same', '1.0.0')]),
    projectOf('lib', [locked('acme/x', '1.0.0'), locked('acme/same', '1.0.0')]),
    projectOf('tool', [locked('acme/x', '1.0.0')]),
  ];

  it('names the other projects that declare a package against a different set', () => {
    const sources = sourcesOf({
      app: { r: composerRepository('https://r.test') },
      lib: {},
      tool: {},
    });

    assert.deepEqual(routeWarnings(projects, sources), [
      'acme/same was looked up through the repositories of app. lib declares it against a different set, so what is shown may not be what Composer resolves there.',
      'acme/x was looked up through the repositories of app. lib, tool declare it against a different set, so what is shown may not be what Composer resolves there.',
    ]);
  });

  it('says nothing when the projects use the same repositories for it', () => {
    const same = { r: composerRepository('https://r.test') };

    assert.deepEqual(routeWarnings(projects, sourcesOf({ app: same, lib: same, tool: same })), []);
  });

  it('compares the route of the package, so an only that leaves it out is not a difference', () => {
    const sources = sourcesOf({
      app: { r: composerRepository('https://r.test', { only: ['other/*'] }) },
      lib: {},
      tool: {},
    });

    assert.deepEqual(routeWarnings(projects, sources), []);
  });
});

describe('resolveRoute', () => {
  const route = (project: unknown, ignored = 0, name = 'acme/x') => {
    const plan = planLookup(
      name,
      [projectOf('app', [locked(name, '1.0.0')])],
      sourcesOf({ app: project }, { ignored: { app: ignored } }),
    );

    if (plan.kind !== 'ask') {
      throw new Error('expected a route that asks');
    }

    return plan.route;
  };
  const answers =
    (
      by: Record<string, readonly PackageRelease[] | undefined | Error>,
      asked: string[] = [],
    ): AskRepository =>
    (step) => {
      const key = step.kind === 'packagist' ? 'Packagist' : step.label;
      asked.push(key);
      const answer = by[key];

      return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
    };

  it('takes the releases of the first repository that has the package, and asks no further', async () => {
    const asked: string[] = [];
    const lookup = await resolveRoute(
      route({
        one: composerRepository('https://1.test'),
        two: composerRepository('https://2.test'),
      }),
      answers(
        { one: [release('1.0.0')], two: [release('9.0.0')], Packagist: [release('8.0.0')] },
        asked,
      ),
    );

    assert.deepEqual(asked, ['one']);
    assert.equal(lookup.status, 'found');
    assert.deepEqual(lookup.from, ['one']);
    assert.deepEqual(
      lookup.releases.map(({ version }) => version),
      ['1.0.0'],
    );
    assert.equal(lookup.onPackagist, undefined);
  });

  it('marks a package Packagist supplied, so its advisories are asked for', async () => {
    const lookup = await resolveRoute(
      route({ one: composerRepository('https://1.test') }),
      answers({ one: undefined, Packagist: [release('2.0.0')] }),
    );

    assert.equal(lookup.status, 'found');
    assert.equal(lookup.onPackagist, true);
    assert.deepEqual(lookup.from, ['Packagist']);
  });

  it('adds up the releases of a repository that is not canonical, and goes on', async () => {
    const lookup = await resolveRoute(
      route({ one: composerRepository('https://1.test', { canonical: false }) }),
      answers({
        one: [release('1.0.0'), release('2.0.0')],
        Packagist: [release('2.0.0'), release('3.0.0')],
      }),
    );

    assert.deepEqual(
      lookup.releases.map(({ version }) => version),
      ['1.0.0', '2.0.0', '3.0.0'],
    );
    assert.deepEqual(lookup.from, ['one', 'Packagist']);
    assert.equal(lookup.onPackagist, true);
  });

  it('goes on from a Packagist the project redefined as not canonical, to a repository after it', async () => {
    const asked: string[] = [];
    const lookup = await resolveRoute(
      route({
        'packagist.org': composerRepository('https://repo.packagist.org', { canonical: false }),
        late: composerRepository('https://late.test'),
      }),
      answers({ Packagist: [release('1.0.0')], late: [release('2.0.0')] }, asked),
    );

    assert.deepEqual(asked, ['Packagist', 'late']);
    assert.deepEqual(lookup.from, ['Packagist', 'late']);
    assert.equal(lookup.onPackagist, true);
  });

  it('reports a failure as one, with the repository named, even when a later one has the package', async () => {
    const lookup = await resolveRoute(
      route({ one: composerRepository('https://1.test') }),
      answers({ one: new RepositoryError('answered HTTP 503'), Packagist: [release('1.0.0')] }),
    );

    assert.equal(lookup.status, 'failed');
    assert.equal(lookup.message, 'one answered HTTP 503.');
  });

  it('reports a failure of Packagist in the words it always used', async () => {
    const lookup = await resolveRoute(
      route({}),
      answers({ Packagist: new Error('Packagist answered 503 for acme/x.') }),
    );

    assert.equal(lookup.status, 'failed');
    assert.equal(
      lookup.message,
      'Packagist could not be asked: Packagist answered 503 for acme/x.',
    );
  });

  it('never repeats an error that is not one of its own, which could hold an address', async () => {
    const lookup = await resolveRoute(
      route({ one: composerRepository('https://1.test') }),
      answers({ one: new Error('GET https://user:secret@1.test failed') }),
    );

    assert.equal(lookup.status, 'failed');
    assert.doesNotMatch(lookup.message ?? '', /secret|1\.test/u);
  });

  it('says a package is missing from the repositories that were asked, and from Packagist alone in its old words', async () => {
    const both = await resolveRoute(
      route({ one: composerRepository('https://1.test') }),
      answers({ one: undefined, Packagist: undefined }),
    );
    const only = await resolveRoute(route({}), answers({ Packagist: undefined }));

    assert.equal(both.status, 'notFound');
    assert.equal(both.message, 'Not found in one, Packagist.');
    assert.equal(only.status, 'notFound');
    assert.equal(only.message, NOT_ON_PACKAGIST);
  });

  it('skips, never reports missing, when a repository that could hold the package cannot be asked', async () => {
    const lookup = await resolveRoute(
      route([{ type: 'vcs', url: 'https://x.test' }]),
      answers({ Packagist: undefined }),
    );

    assert.equal(lookup.status, 'skipped');
    assert.match(
      lookup.message ?? '',
      /Not found in Packagist\. It may come from vcs repository 1 \(vcs repositories cannot be queried without Composer\)/u,
    );
  });

  it('treats a repository that is not a v2 one as one it cannot ask', async () => {
    const lookup = await resolveRoute(
      route({ old: composerRepository('https://old.test') }),
      answers({ old: new UnsupportedRepositoryError(), Packagist: undefined }),
    );

    assert.equal(lookup.status, 'skipped');
    assert.match(lookup.message ?? '', /old \(does not serve Composer's v2 metadata/u);
  });

  it('lets a repository whose only names the package be the answer, and does not ask Packagist', async () => {
    const asked: string[] = [];
    const lookup = await resolveRoute(
      route([{ type: 'vcs', url: 'https://x.test', only: ['acme/*'] }], 0),
      answers({ Packagist: [release('1.0.0')] }, asked),
    );

    assert.deepEqual(asked, []);
    assert.equal(lookup.status, 'skipped');
  });

  it('skips, with the reason, a package the workspace’s ignored repositories may supply', async () => {
    const lookup = await resolveRoute(route({}, 2), answers({ Packagist: undefined }));

    assert.equal(lookup.status, 'skipped');
    assert.match(lookup.message ?? '', /ignored until it is trusted/u);
  });

  it('keeps the route it answered for, so a route that changes asks again', async () => {
    const plan = route({});
    const lookup = await resolveRoute(plan, answers({ Packagist: [release('1.0.0')] }));

    assert.equal(lookup.routeKey, plan.key);
  });

  it('passes an abort on', async () => {
    const abort = Object.assign(new Error('cancelled'), { name: 'AbortError' });

    await assert.rejects(resolveRoute(route({}), answers({ Packagist: abort })), /cancelled/u);
  });
});

describe('failedLookup', () => {
  it('carries the reason, so a failure is never taken for a missing package', () => {
    assert.deepEqual(failedLookup('Packagist answered 503 for psr/log.'), {
      message: 'Packagist answered 503 for psr/log.',
      releases: [],
      status: 'failed',
    });
  });
});

describe('namesToAudit', () => {
  const missing: PackageLookup = { message: NOT_ON_PACKAGIST, releases: [], status: 'notFound' };

  it('names only found packages that have a locked version where Packagist is on', () => {
    const projects = [
      projectOf('app', [
        locked('a/found', '1.0.0'),
        locked('a/missing', '1.0.0'),
        locked('a/pending', '1.0.0'),
        dependency('a/unlocked'),
        locked('a/failed', '1.0.0'),
      ]),
    ];
    const lookups = new Map<string, PackageLookup>([
      ['a/found', found],
      ['a/missing', missing],
      ['a/unlocked', found],
      ['a/failed', failedLookup('down')],
    ]);

    assert.deepEqual(namesToAudit(projects, lookups), ['a/found']);
  });

  it('leaves out a package a private repository supplied, so its name is not sent to Packagist', () => {
    const projects = [projectOf('app', [locked('a/private', '1.0.0')])];
    const lookups = new Map<string, PackageLookup>([
      ['a/private', { from: ['acme'], releases: [], status: 'found' }],
    ]);

    assert.deepEqual(namesToAudit(projects, lookups), []);
  });

  it('leaves out a package whose only locked installs are local or where Packagist is off', () => {
    const projects = [
      projectOf('off', [locked('a/x', '1.0.0')], { packagistDisabled: true }),
      projectOf('local', [locked('a/y', '1.0.0', { local: true })]),
      projectOf('on', [locked('a/z', '1.0.0')]),
    ];
    const lookups = new Map<string, PackageLookup>(
      ['a/x', 'a/y', 'a/z'].map((name) => [name, found]),
    );

    assert.deepEqual(namesToAudit(projects, lookups), ['a/z']);
  });

  it('lists a package once however many projects lock it', () => {
    const projects = [
      projectOf('a', [locked('a/x', '1.0.0')]),
      projectOf('b', [locked('a/x', '1.1.0')]),
    ];

    assert.deepEqual(namesToAudit(projects, new Map([['a/x', found]])), ['a/x']);
  });
});

describe('withAdvisories and withAuditError', () => {
  const advisory = { affectedVersions: '<1.0.0', id: 'A', severity: 'high', title: 'A' } as const;

  it('adds advisories to a lookup without disturbing what it already knew', () => {
    const lookup: PackageLookup = { message: 'm', releases: [], status: 'found' };

    assert.deepEqual(withAdvisories(lookup, [advisory]), { ...lookup, advisories: [advisory] });
    assert.equal(lookup.advisories, undefined);
  });

  it('forgets an earlier failure once advisories arrive, and earlier advisories once a fetch fails', () => {
    const failed = withAuditError(found, 'Packagist answered 503 for the security advisories.');
    const recovered = withAdvisories(failed, []);
    const failedAgain = withAuditError(recovered, 'down');

    assert.equal(failed.auditError, 'Packagist answered 503 for the security advisories.');
    assert.deepEqual(recovered.advisories, []);
    assert.equal(recovered.auditError, undefined);
    assert.equal(failedAgain.auditError, 'down');
    assert.equal(failedAgain.advisories, undefined);
  });
});
