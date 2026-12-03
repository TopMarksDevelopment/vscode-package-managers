import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import type { PackageLookup } from '../extension/installedPackages';
import { buildInstalledPackages } from '../extension/installedPackages';
import { lookupKeyOf, repositoryAuditKey } from '../extension/packageChecks';
import { describePackage } from '../extension/packageDetails';
import { declarationKey } from '../extension/projects';
import type { RepositoryRoute } from '../extension/projects';
import { parseListing } from '../extension/repository';
import type { DependencyReference, ProjectSummary } from '../shared/model';

const listing = (name: string): ReturnType<typeof parseListing> =>
  parseListing(
    JSON.parse(
      readFileSync(path.join(__dirname, 'fixtures', 'pubdev', `listing-${name}.json`), 'utf8'),
    ),
    name,
  );

const project = (name: string, packages: ProjectSummary['packages']): ProjectSummary => ({
  environment: {},
  flutter: false,
  ignoredAdvisories: [],
  lock: { kind: 'read', relativePath: `${name}/pubspec.lock` },
  name,
  notes: [],
  packages,
  relativePath: `${name}/pubspec.yaml`,
  uri: `file:///work/${name}/pubspec.yaml`,
});

const PUB = (name: string): RepositoryRoute => ({
  host: 'pub.dev',
  kind: 'repository',
  name,
  url: 'https://pub.dev',
});
const CORP = (name: string): RepositoryRoute => ({
  host: 'corp.example',
  kind: 'repository',
  name,
  url: 'https://corp.example/pub/',
});

/** Where each non-skipped declaration of a project is looked up: pub.dev, unless it names a host. */
function routesOf(...projects: readonly ProjectSummary[]): Map<string, RepositoryRoute> {
  return new Map(
    projects.flatMap((entry) =>
      entry.packages
        .filter((reference) => reference.skippedReason === undefined)
        .map((reference): [string, RepositoryRoute] => [
          declarationKey(entry.uri, reference.section, reference.name),
          reference.repository === 'corp.example' ? CORP(reference.name) : PUB(reference.name),
        ]),
    ),
  );
}

describe('buildInstalledPackages', () => {
  const app = project('app', [
    {
      constraint: '^5.4.0',
      locked: '5.4.2',
      name: 'dio',
      notes: [],
      overridden: false,
      repository: 'pub.dev',
      section: 'dependencies',
      source: 'hosted',
    },
    {
      constraint: '^1.0.0',
      locked: '1.11.1',
      name: 'pedantic',
      notes: [],
      overridden: false,
      repository: 'pub.dev',
      section: 'dev_dependencies',
      source: 'hosted',
    },
    {
      name: 'flutter',
      notes: [],
      overridden: false,
      sdk: 'flutter',
      section: 'dependencies',
      skippedReason: 'SDK',
      source: 'sdk',
    },
  ]);
  const tool = project('tool', [
    {
      constraint: '^5.0.0',
      locked: '5.4.2',
      name: 'dio',
      notes: [],
      overridden: false,
      section: 'dependencies',
      skippedReason: 'elsewhere',
      source: 'hosted',
    },
  ]);

  it('groups every declaration by name, in name order, and says which are skipped', () => {
    const packages = buildInstalledPackages([app, tool], new Map());

    assert.deepEqual(
      packages.map((entry) => [entry.id, entry.installs.length, entry.lookup]),
      [
        ['dio', 2, 'notAsked'],
        ['flutter', 1, 'skipped'],
        ['pedantic', 1, 'notAsked'],
      ],
    );
  });

  it('marks a retracted locked version only where its repository was asked, and a discontinued package', () => {
    const packages = buildInstalledPackages(
      [app, tool],
      new Map([
        [lookupKeyOf(PUB('dio')), { listing: listing('dio'), status: 'found' as const }],
        [lookupKeyOf(PUB('pedantic')), { listing: listing('pedantic'), status: 'found' as const }],
      ]),
      { declarations: routesOf(app) },
    );
    const dio = packages.find((entry) => entry.id === 'dio');

    assert.deepEqual(
      dio?.installs.map((install) => install.retracted),
      [true, false],
    );
    assert.match(dio?.retracted ?? '', /^Retracted: 5\.4\.2 in app\./u);
    assert.deepEqual(packages.find((entry) => entry.id === 'pedantic')?.discontinued, {
      replacedBy: 'lints',
    });
  });
});

describe('describePackage', () => {
  it('shows the version asked for, else the newest release that is not retracted', () => {
    const source = {
      id: 'dio',
      listing: listing('dio'),
      name: 'dio',
      notes: [],
      repository: 'pub.dev',
    };

    assert.equal(describePackage(source, '5.4.2').selected?.version, '5.4.2');
    assert.equal(describePackage(source, '5.4.2').selected?.retracted, true);
    assert.equal(describePackage(source).selected?.version, '5.11.1');
    assert.deepEqual(describePackage(source).links, [
      { label: 'pub.dev', url: 'https://pub.dev/packages/dio' },
    ]);
  });

  it('links nothing for a package of another repository', () => {
    const source = {
      id: 'dio',
      listing: listing('dio'),
      name: 'dio',
      notes: [],
      repository: 'corp.example',
    };

    assert.deepEqual(describePackage(source).links, []);
  });
});

describe('the checks in the Installed rows', () => {
  const hosted = (name: string, extra: Partial<DependencyReference> = {}): DependencyReference => ({
    constraint: '^1.0.0',
    locked: '1.0.0',
    name,
    notes: [],
    overridden: false,
    repository: 'pub.dev',
    section: 'dependencies',
    source: 'hosted',
    ...extra,
  });
  const found = (name: string, route = PUB(name)): [string, PackageLookup] => [
    lookupKeyOf(route),
    { listing: listing(name), status: 'found' },
  ];
  const checked = (...ids: string[]): AuditResult => ({
    findings: ids.map((id) => ({ aliases: [], id, severity: 'high' as const, title: id })),
    status: 'checked',
    unreadable: [],
  });
  const row = (
    packages: ReturnType<typeof buildInstalledPackages>,
    id: string,
  ): ReturnType<typeof buildInstalledPackages>[number] => {
    const entry = packages.find((candidate) => candidate.id === id);

    assert.ok(entry, id);
    return entry;
  };

  it('offers http 0.13.0 the newest version past ^0.13.0, and its lock the one inside it', () => {
    const app = project('app', [hosted('http', { constraint: '^0.13.0', locked: '0.13.0' })]);
    const [install] = row(
      buildInstalledPackages([app], new Map([found('http')]), { declarations: routesOf(app) }),
      'http',
    ).installs;

    assert.equal(install?.updateVersion, '1.6.0');
    assert.equal(install.updateRoute, 'past');
    assert.equal(install.lockUpdateVersion, '0.13.6');
  });

  it('puts the newest update on the row, and says nothing of one whose repository has not answered', () => {
    const app = project('app', [hosted('http', { constraint: '^0.13.0', locked: '0.13.0' })]);
    const answered = buildInstalledPackages([app], new Map([found('http')]), {
      declarations: routesOf(app),
    });
    const silent = buildInstalledPackages([app], new Map(), { declarations: routesOf(app) });

    assert.equal(row(answered, 'http').updateVersion, '1.6.0');
    assert.equal(row(silent, 'http').installs[0]?.updateVersion, undefined);
    assert.equal(row(silent, 'http').installs[0]?.updateGap, undefined);
  });

  it('never offers an update for a package with no lock, a failed lookup or one the repository lacks', () => {
    const { locked: _locked, ...unlocked } = hosted('http');
    const app = project('app', [unlocked, hosted('dio'), hosted('pedantic')]);
    const packages = buildInstalledPackages(
      [app],
      new Map<string, PackageLookup>([
        found('http'),
        [lookupKeyOf(PUB('dio')), { message: 'pub.dev answered 503 for dio.', status: 'failed' }],
        [
          lookupKeyOf(PUB('pedantic')),
          { message: 'pedantic was not found on pub.dev.', status: 'notFound' },
        ],
      ]),
      { declarations: routesOf(app) },
    );

    assert.match(row(packages, 'http').installs[0]?.updateGap ?? '', /No version is locked/u);
    assert.match(row(packages, 'dio').installs[0]?.updateGap ?? '', /503/u);
    assert.match(row(packages, 'pedantic').installs[0]?.updateGap ?? '', /not found/u);

    for (const id of ['http', 'dio', 'pedantic']) {
      assert.equal(row(packages, id).installs[0]?.updateVersion, undefined, id);
    }
  });

  it('says an overridden, git, path or SDK dependency was not looked up, for updates and advisories alike', () => {
    const app = project('app', [
      hosted('fixed', {
        overridden: true,
        skippedReason: 'An overridden package is not looked up.',
      }),
      hosted('forked', { skippedReason: 'A git dependency is not looked up.', source: 'git' }),
    ]);
    const packages = buildInstalledPackages([app], new Map(), { declarations: routesOf(app) });

    for (const [id, reason] of [
      ['fixed', /overridden/u],
      ['forked', /git/u],
    ] as const) {
      const [install] = row(packages, id).installs;

      assert.match(install?.updateGap ?? '', reason);
      assert.match(install?.vulnerabilityGap ?? '', reason);
      assert.equal(install?.vulnerabilities.length, 0);
    }
  });

  it('reports what OSV found for a pub.dev package, and the worst severity on the row', () => {
    const app = project('app', [hosted('http', { constraint: '^0.13.0', locked: '0.13.0' })]);
    const packages = buildInstalledPackages([app], new Map([found('http')]), {
      audits: new Map([[auditKey('http', '0.13.0'), checked('GHSA-4rgh-jx4f-qfcq')]]),
      declarations: routesOf(app),
      trusted: true,
    });

    assert.deepEqual(
      row(packages, 'http').installs[0]?.vulnerabilities.map((entry) => entry.id),
      ['GHSA-4rgh-jx4f-qfcq'],
    );
    assert.equal(row(packages, 'http').highestSeverity, 'high');
  });

  it('says in an untrusted workspace that nothing was sent to OSV, and gives no advisory a stale answer', () => {
    const app = project('app', [hosted('http', { constraint: '^0.13.0', locked: '0.13.0' })]);
    const [install] = row(
      buildInstalledPackages([app], new Map([found('http')]), {
        audits: new Map([[auditKey('http', '0.13.0'), checked('GHSA-x')]]),
        declarations: routesOf(app),
        trusted: false,
      }),
      'http',
    ).installs;

    assert.match(install?.vulnerabilityGap ?? '', /not trusted/u);
    assert.deepEqual(install?.vulnerabilities, []);
  });

  it('never reads an incomplete, failed or unreadable answer as clear', () => {
    const app = project('app', [
      hosted('http', { locked: '0.13.0' }),
      hosted('dio'),
      hosted('pedantic'),
    ]);
    const packages = buildInstalledPackages([app], new Map(), {
      audits: new Map<string, AuditResult>([
        [auditKey('http', '0.13.0'), { status: 'incomplete' }],
        [auditKey('dio', '1.0.0'), { message: 'api.osv.dev answered 500', status: 'failed' }],
        [
          auditKey('pedantic', '1.0.0'),
          { findings: [], status: 'checked', unreadable: ['GHSA-aaaa-bbbb-cccc'] },
        ],
      ]),
      declarations: routesOf(app),
      trusted: true,
    });

    assert.match(row(packages, 'http').installs[0]?.vulnerabilityGap ?? '', /not fully checked/u);
    assert.match(row(packages, 'dio').installs[0]?.vulnerabilityGap ?? '', /500/u);
    assert.match(
      row(packages, 'pedantic').installs[0]?.vulnerabilityGap ?? '',
      /GHSA-aaaa-bbbb-cccc/u,
    );
  });

  it('reads a third-party repository’s own advisories only when its listing says it serves them', () => {
    const corp = (name: string, advisoriesUpdated?: string): [string, PackageLookup] => [
      lookupKeyOf(CORP(name)),
      {
        listing: parseListing(
          {
            ...(advisoriesUpdated ? { advisoriesUpdated } : {}),
            versions: [{ pubspec: {}, version: '1.0.0' }],
          },
          name,
        ),
        status: 'found',
      },
    ];
    const app = project('app', [
      hosted('with_advisories', { repository: 'corp.example' }),
      hosted('without', { repository: 'corp.example' }),
    ]);
    const packages = buildInstalledPackages(
      [app],
      new Map([corp('with_advisories', '2026-01-01T00:00:00Z'), corp('without')]),
      {
        audits: new Map([
          [repositoryAuditKey(CORP('with_advisories'), '1.0.0'), checked('GHSA-corp')],
        ]),
        declarations: routesOf(app),
        trusted: true,
      },
    );

    assert.deepEqual(
      row(packages, 'with_advisories').installs[0]?.vulnerabilities.map((entry) => entry.id),
      ['GHSA-corp'],
    );
    assert.match(
      row(packages, 'without').installs[0]?.vulnerabilityGap ?? '',
      /does not say it serves/u,
    );
  });

  it('does not give a third-party package OSV’s answer for a pub.dev package of the same name', () => {
    const app = project('app', [hosted('shared', { repository: 'corp.example' })]);
    const packages = buildInstalledPackages([app], new Map(), {
      audits: new Map([[auditKey('shared', '1.0.0'), checked('GHSA-pubdev-only')]]),
      declarations: routesOf(app),
      trusted: true,
    });

    assert.deepEqual(row(packages, 'shared').installs[0]?.vulnerabilities, []);
  });
});

describe('what a project’s ignored_advisories does to the view', () => {
  it('adds a note to the advisory it names, by id or alias, and still lists it', () => {
    const app: ProjectSummary = {
      ...project('app', [
        {
          constraint: '^0.13.0',
          locked: '0.13.0',
          name: 'http',
          notes: [],
          overridden: false,
          repository: 'pub.dev',
          section: 'dependencies',
          source: 'hosted',
        },
      ]),
      ignoredAdvisories: ['CVE-2020-35669'],
    };
    const finding: AuditResult = {
      findings: [
        {
          aliases: ['CVE-2020-35669'],
          id: 'GHSA-4rgh-jx4f-qfcq',
          severity: 'moderate',
          title: 'http leaks',
        },
        { aliases: [], id: 'GHSA-other', severity: 'low', title: 'another' },
      ],
      status: 'checked',
      unreadable: [],
    };
    const [row] = buildInstalledPackages([app], new Map(), {
      audits: new Map([[auditKey('http', '0.13.0'), finding]]),
      declarations: routesOf(app),
      trusted: true,
    });

    assert.deepEqual(
      row?.installs[0]?.vulnerabilities.map((entry) => entry.title),
      ['http leaks (ignored by this project)', 'another'],
    );
  });
});
