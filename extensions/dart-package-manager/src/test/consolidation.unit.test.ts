import assert from 'node:assert/strict';

import type { ConsolidationInput } from '../extension/consolidation';
import { assessConsolidation } from '../extension/consolidation';
import type { Listing } from '../extension/repository';
import type { PackageInstall, ProjectSummary } from '../shared/model';

const REPO = 'https://pub.dev';

const listing = (
  ...versions: (string | [string, { retracted?: boolean; sdk?: string }])[]
): Listing => ({
  truncated: false,
  versions: versions.map((entry) => {
    const [version, extra] = typeof entry === 'string' ? [entry, {}] : entry;

    return {
      retracted: extra.retracted ?? false,
      version,
      ...(extra.sdk ? { sdk: extra.sdk } : {}),
    };
  }),
});

const project = (name: string, extra: Partial<ProjectSummary> = {}): ProjectSummary => ({
  environment: { sdk: '^3.6.0' },
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: `${name}/pubspec.lock` },
  name,
  notes: [],
  packages: [],
  relativePath: `${name}/pubspec.yaml`,
  uri: `/ws/${name}/pubspec.yaml`,
  ...extra,
});

const input = (
  name: string,
  locked: string,
  constraint: string,
  extra: {
    install?: Partial<PackageInstall>;
    listing?: Listing;
    project?: Partial<ProjectSummary>;
    routeUrl?: string;
  } = {},
): ConsolidationInput => ({
  install: {
    constraint,
    locked,
    notes: [],
    overridden: false,
    projectName: name,
    projectUri: `/ws/${name}/pubspec.yaml`,
    repository: 'pub.dev',
    retracted: false,
    section: 'dependencies',
    source: 'hosted',
    vulnerabilities: [],
    ...extra.install,
  },
  listing: extra.listing ?? listing('1.0.0', '1.5.0', '2.0.0', '2.1.0'),
  project: project(name, extra.project),
  routeUrl: extra.routeUrl ?? REPO,
});

describe('assessConsolidation', () => {
  it('needs nothing when every lock agrees', () => {
    const result = assessConsolidation([
      input('a', '2.1.0', '^2.0.0'),
      input('b', '2.1.0', '^2.1.0'),
    ]);

    assert.equal(result.consolidation, undefined);
  });

  it('moves the lock alone where the constraint allows the target and nothing newer', () => {
    const result = assessConsolidation([
      input('a', '2.1.0', '^2.0.0'),
      input('b', '2.0.0', '^2.0.0'),
    ]);

    assert.deepEqual(result.consolidation, { kind: 'needed', version: '2.1.0' });
    assert.deepEqual(result.installs[1]?.consolidation, {
      kind: 'move',
      version: '2.1.0',
      via: 'upgrade',
    });
    assert.equal(result.installs[0]?.consolidation, undefined);
  });

  it('raises the constraint to ^target where it does not allow the target', () => {
    const result = assessConsolidation([
      input('a', '2.1.0', '^2.0.0'),
      input('b', '1.5.0', '^1.0.0'),
    ]);

    assert.deepEqual(result.installs[1]?.consolidation, {
      kind: 'move',
      version: '2.1.0',
      via: 'add',
    });
  });

  it('holds where pub would land past the target, since it always takes the newest allowed', () => {
    const result = assessConsolidation([input('a', '1.5.0', '^1.0.0'), input('b', '1.0.0', 'any')]);
    const held = result.installs[1]?.consolidation;

    assert.equal(held?.kind, 'hold');
    assert.match(held?.kind === 'hold' ? held.reason : '', /pub upgrade would move it to 2\.1\.0/u);
  });

  it('holds where the lock does not match the pubspec, since upgrade would apply the pending edits', () => {
    const result = assessConsolidation([
      input('a', '2.1.0', '^2.0.0'),
      input('b', '2.0.0', '^2.0.0', { project: { lockStale: 'pubspec.lock does not match.' } }),
    ]);

    assert.deepEqual(result.installs[1]?.consolidation, {
      kind: 'hold',
      reason: 'pubspec.lock does not match.',
    });
  });

  it('holds a declaration or a project that cannot be changed, with its reason', () => {
    const result = assessConsolidation([
      input('a', '2.1.0', '^2.0.0'),
      input('b', '2.0.0', '^2.0.0', {
        install: { changeBlockedReason: 'It is in both sections.' },
      }),
      input('c', '2.0.0', '^2.0.0', { project: { changeBlockedReason: 'Dart was not found.' } }),
    ]);

    assert.deepEqual(
      result.installs.map((install) => install.consolidation),
      [
        undefined,
        { kind: 'hold', reason: 'It is in both sections.' },
        { kind: 'hold', reason: 'Dart was not found.' },
      ],
    );
  });

  it('leaves out a name that comes from two repositories, which may be two packages', () => {
    const result = assessConsolidation([
      input('a', '2.1.0', '^2.0.0'),
      input('b', '2.0.0', '^2.0.0', {
        install: { repository: 'corp.example' },
        routeUrl: 'https://corp.example/pub/',
      }),
    ]);

    assert.equal(result.consolidation?.kind, 'unavailable');
    assert.match(
      result.consolidation?.kind === 'unavailable' ? result.consolidation.reason : '',
      /pub\.dev, corp\.example/u,
    );
  });

  it('moves nothing to a retracted target, and leaves git, path, SDK and overridden ones out', () => {
    const retracted = assessConsolidation([
      input('a', '2.1.0', '^2.0.0', { listing: listing('2.0.0', ['2.1.0', { retracted: true }]) }),
      input('b', '2.0.0', '^2.0.0', { listing: listing('2.0.0', ['2.1.0', { retracted: true }]) }),
    ]);

    assert.equal(retracted.consolidation?.kind, 'unavailable');

    const others = assessConsolidation([
      input('a', '2.1.0', '^2.0.0'),
      input('b', '2.0.0', '^2.0.0', { install: { overridden: true } }),
      input('c', '1.0.0', 'any', { install: { source: 'git' } }),
    ]);

    assert.equal(others.consolidation, undefined);
  });

  it('holds where the target needs a newer Dart than runs the change', () => {
    const result = assessConsolidation(
      [
        input('a', '2.1.0', '^2.0.0', { listing: listing('2.0.0', ['2.1.0', { sdk: '^3.20.0' }]) }),
        input('b', '2.0.0', '^2.0.0', { listing: listing('2.0.0', ['2.1.0', { sdk: '^3.20.0' }]) }),
      ],
      { installedSdks: () => ({ dart: '3.14.1' }) },
    );

    assert.equal(result.installs[1]?.consolidation?.kind, 'hold');
  });
});
