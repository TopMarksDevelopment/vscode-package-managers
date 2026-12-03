import assert from 'node:assert/strict';

import { declarationBlockReason, projectBlockReason } from '../extension/changeGuards';
import type { DependencyReference, ProjectSummary } from '../shared/model';

const project = (extra: Partial<ProjectSummary> = {}): ProjectSummary => ({
  environment: { sdk: '^3.6.0' },
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: 'app/pubspec.lock' },
  name: 'app',
  notes: [],
  packages: [],
  relativePath: 'app/pubspec.yaml',
  uri: '/ws/app/pubspec.yaml',
  ...extra,
});

const reference = (extra: Partial<DependencyReference> = {}): DependencyReference => ({
  constraint: '^1.0.0',
  locked: '1.0.0',
  name: 'alpha',
  notes: [],
  overridden: false,
  section: 'dependencies',
  source: 'hosted',
  ...extra,
});

const DART = { dart: '3.14.1' };

describe('projectBlockReason', () => {
  it('lets a readable project with a Dart that suits it be changed', () => {
    assert.equal(projectBlockReason(project(), DART), undefined);
    assert.equal(projectBlockReason(project({ lock: { kind: 'none' } }), DART), undefined);
  });

  it('runs nothing while PUB_HOSTED_URL is one pub refuses, and never repeats it', () => {
    const reason = projectBlockReason(project(), DART, true);

    assert.match(reason ?? '', /no pub command is run/u);
  });

  it('refuses a pubspec or a lock it could not read, since the result could not be checked', () => {
    assert.match(projectBlockReason(project({ unread: true }), DART) ?? '', /could not be read/u);
    assert.match(
      projectBlockReason(
        project({ lock: { kind: 'unread', reason: 'bad', relativePath: 'app/pubspec.lock' } }),
        DART,
      ) ?? '',
      /app\/pubspec\.lock could not be read/u,
    );
  });

  it('says why Dart cannot be used, and refuses a Dart the project itself excludes', () => {
    assert.equal(
      projectBlockReason(project(), { reason: 'Dart was not found.' }),
      'Dart was not found.',
    );
    assert.match(
      projectBlockReason(project({ environment: { sdk: '^3.20.0' } }), DART) ?? '',
      /declares Dart \^3\.20\.0.*3\.14\.1/u,
    );
    assert.match(
      projectBlockReason(
        project({ environment: { flutter: '>=3.60.0', sdk: '^3.6.0' }, flutter: true }),
        {
          dart: '3.14.0',
          flutter: '3.50.0',
        },
      ) ?? '',
      /declares Flutter >=3\.60\.0.*3\.50\.0/u,
    );
  });

  it('is not decided before Dart has been asked', () => {
    assert.equal(projectBlockReason(project(), undefined), undefined);
  });
});

describe('declarationBlockReason', () => {
  const source = { kind: 'default' } as const;

  it('lets a hosted declaration be changed at the repository it names', () => {
    assert.equal(declarationBlockReason(reference(), source, false), undefined);
    assert.equal(
      declarationBlockReason(reference(), { kind: 'url', url: 'https://corp.example/pub/' }, false),
      undefined,
    );
  });

  it('never changes a git, path, SDK or overridden dependency, or one pub refuses', () => {
    for (const kind of ['git', 'path', 'sdk', 'invalid'] as const) {
      assert.match(
        declarationBlockReason(reference({ source: kind }), undefined, false) ?? '',
        /not changed from here|pub would refuse/u,
        kind,
      );
    }

    assert.match(
      declarationBlockReason(reference({ overridden: true }), source, false) ?? '',
      /overrid/u,
    );
  });

  it('refuses a hosted address pub would refuse, and one whose source is unknown', () => {
    assert.match(
      declarationBlockReason(
        reference(),
        { kind: 'refused', reason: 'it has a user name' },
        false,
      ) ?? '',
      /it has a user name/u,
    );
    assert.match(declarationBlockReason(reference(), undefined, false) ?? '', /repository/u);
  });

  it('refuses a package declared in both sections, which pub add cannot be told apart', () => {
    assert.match(
      declarationBlockReason(reference(), source, true) ?? '',
      /both dependencies and dev_dependencies/u,
    );
  });
});
