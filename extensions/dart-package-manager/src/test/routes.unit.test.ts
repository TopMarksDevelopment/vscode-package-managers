import assert from 'node:assert/strict';

import type { PackageLookup } from '../extension/installedPackages';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { LockedPackage } from '../extension/lock';
import { checkPackages, planLookups } from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import type { Declaration } from '../extension/pubspec';
import type { DefaultRoute } from '../extension/routes';
import { defaultRepositoryOf, routeOf } from '../extension/routes';
import { MemoryFiles } from './support/files';

const PUB = defaultRepositoryOf({});
const MIRROR = defaultRepositoryOf({ PUB_HOSTED_URL: 'https://mirror.example/pub' });

const hosted = (extra: Partial<Extract<Declaration, { kind: 'hosted' }>> = {}): Declaration => ({
  constraint: '^1.0.0',
  kind: 'hosted',
  name: 'http',
  ...extra,
});

const locked = (hostedUrl: string): LockedPackage => ({
  hostedUrl,
  source: 'hosted',
  version: '1.0.0',
});

function target(
  declaration: Declaration,
  lock: LockedPackage | undefined,
  trusted: boolean,
  defaultRoute: DefaultRoute = PUB,
): string {
  const route = routeOf(declaration, lock, { defaultRoute, trusted });
  return route.kind === 'repository' ? `${route.url} ${route.name}` : `unchecked: ${route.reason}`;
}

describe('the default repository', () => {
  it('is pub.dev when PUB_HOSTED_URL is unset', () => {
    assert.deepEqual(PUB.summary, { host: 'pub.dev', origin: 'pub.dev' });
  });

  it('is PUB_HOSTED_URL, normalised as pub normalises it', () => {
    assert.equal(MIRROR.kind === 'url' ? MIRROR.url : '', 'https://mirror.example/pub/');
    assert.deepEqual(MIRROR.summary, { host: 'mirror.example', origin: 'environment' });
  });

  it('is never pub.dev when PUB_HOSTED_URL is one pub would refuse, and never repeats it', () => {
    for (const value of ['', 'mirror.example', 'https://user:hunter2@mirror.example/']) {
      const route = defaultRepositoryOf({ PUB_HOSTED_URL: value });

      assert.equal(route.kind, 'refused', value);
      assert.equal(route.summary.origin, 'environment');
      assert.equal(route.summary.host, undefined);
      assert.ok(!JSON.stringify(route).includes('hunter2'));
      assert.equal(
        target(hosted(), undefined, true, route).startsWith('unchecked: PUB_HOSTED_URL'),
        true,
      );
    }
  });
});

describe('the route of a declaration (decision D3)', () => {
  it('asks the default repository for a declaration that names none, trusted or not', () => {
    assert.equal(target(hosted(), undefined, false), 'https://pub.dev http');
    assert.equal(target(hosted(), undefined, true, MIRROR), 'https://mirror.example/pub/ http');
  });

  it('asks a hosted: address only once the workspace is trusted', () => {
    const declaration = hosted({ hostedUrl: 'https://corp.example/pub' });

    assert.match(target(declaration, undefined, false), /^unchecked: .*trusted/u);
    assert.equal(target(declaration, undefined, true), 'https://corp.example/pub/ http');
  });

  it('asks a hosted: address that is the default repository whatever the trust', () => {
    assert.equal(
      target(hosted({ hostedUrl: 'https://pub.dartlang.org' }), undefined, false),
      'https://pub.dev http',
    );
  });

  it('takes the lock’s address in a trusted workspace, where pub resolved it', () => {
    assert.equal(
      target(hosted(), locked('https://corp.example/pub/'), true),
      'https://corp.example/pub/ http',
    );
  });

  // A lock that resolved a package from a repository of its own says the name may be private: before
  // trust it is not looked up at all, and its name is never sent to the default repository instead.
  it('looks up nothing, before trust, for a declaration whose lock names another repository', () => {
    for (const [lock, defaultRoute] of [
      ['https://corp.example/pub/', PUB],
      ['https://corp.example/pub/', MIRROR],
      // An address that cannot be checked could still be another repository's.
      [String.raw`https://corp.example\pub`, PUB],
    ] as const) {
      assert.match(
        target(hosted(), locked(lock), false, defaultRoute),
        /^unchecked: pubspec\.lock resolved it from a repository of its own, which is asked only once the workspace is trusted/u,
        lock,
      );
    }
  });

  it('asks the default repository before trust where the lock names it, or names pub.dev', () => {
    assert.equal(target(hosted(), locked('https://pub.dev'), false), 'https://pub.dev http');
    assert.equal(
      target(hosted(), locked('https://mirror.example/pub'), false, MIRROR),
      'https://mirror.example/pub/ http',
    );
    // pub.dev's own names are public, and the mirror is the user's: asked there, as once trusted.
    assert.equal(
      target(hosted(), locked('https://pub.dev'), false, MIRROR),
      'https://mirror.example/pub/ http',
    );
  });

  it('never sends to pub.dev on a lock’s word while PUB_HOSTED_URL is set', () => {
    assert.equal(
      target(hosted(), locked('https://pub.dev'), true, MIRROR),
      'https://mirror.example/pub/ http',
    );
    assert.equal(
      target(hosted(), locked('https://pub.dartlang.org'), true, MIRROR),
      'https://mirror.example/pub/ http',
    );
  });

  it('refuses a hosted address it cannot check, and never repeats it', () => {
    const route = routeOf(
      hosted({ hostedUrl: 'https://user:hunter2@corp.example/pub' }),
      undefined,
      { defaultRoute: PUB, trusted: true },
    );

    assert.equal(route.kind, 'unchecked');
    assert.ok(!JSON.stringify(route).includes('hunter2'));
  });

  it('ignores a lock address it cannot check, and uses the declaration’s', () => {
    assert.equal(
      target(hosted(), locked('https://corp.example\\pub'), true),
      'https://pub.dev http',
    );
  });

  it('looks up no git, path or SDK dependency, nor one pub would refuse', () => {
    for (const declaration of [
      { kind: 'git', name: 'g' },
      { kind: 'path', name: 'p' },
      { kind: 'sdk', name: 'flutter', sdk: 'flutter' },
      { kind: 'invalid', name: 'i', reason: 'Its declaration is not a constraint.' },
    ] as const) {
      assert.match(target(declaration, undefined, true), /^unchecked: /u);
    }
  });
});

describe('a package its lock resolved from another repository, before trust', () => {
  const files = (): MemoryFiles =>
    new MemoryFiles(
      new Map([
        [
          '/ws/app/pubspec.yaml',
          'name: app\ndependencies:\n  http: ^1.0.0\n  corp_secret_PLANTED: ^1.0.0\n',
        ],
        [
          '/ws/app/pubspec.lock',
          [
            'packages:',
            '  http:',
            '    dependency: "direct main"',
            '    description: {name: http, sha256: "00", url: "https://pub.dev"}',
            '    source: hosted',
            '    version: "1.2.0"',
            '  corp_secret_PLANTED:',
            '    dependency: "direct main"',
            '    description: {name: corp_secret_PLANTED, sha256: "00", url: "https://corp.example/pub"}',
            '    source: hosted',
            '    version: "1.0.0"',
            'sdks:',
            '  dart: ">=3.0.0 <4.0.0"',
            '',
          ].join('\n'),
        ],
      ]),
    );

  for (const [about, defaultRoute] of [
    ['pub.dev', PUB],
    ['PUB_HOSTED_URL', MIRROR],
  ] as const) {
    it(`asks the default repository (${about}) nothing about it, and says why it is not checked`, async () => {
      const discovery = await discoverProjects(files(), { defaultRoute, trusted: false });
      const lookups = new Map<string, PackageLookup>();
      const asked: string[] = [];

      await checkPackages(
        {
          isCurrent: () => true,
          listing: (route) => {
            asked.push(`${route.url} ${route.name}`);
            return Promise.reject(new Error('answered by no one here'));
          },
          lookups,
          onProgress: () => undefined,
          signal: new AbortController().signal,
        },
        planLookups(discovery, lookups),
      );

      assert.ok(
        asked.every((request) => !request.includes('corp_secret_PLANTED')),
        asked.join('\n'),
      );
      assert.ok(
        asked.some((request) => request.endsWith(' http')),
        'http is still asked',
      );

      const row = buildInstalledPackages(discovery.projects, lookups, {
        declarations: discovery.declarations,
        hostedSources: discovery.hostedSources,
        trusted: false,
      }).find((item) => item.id === 'corp_secret_PLANTED');

      assert.match(
        JSON.stringify(row),
        /repository of its own, which is asked only once the workspace is trusted/u,
      );
    });
  }
});
