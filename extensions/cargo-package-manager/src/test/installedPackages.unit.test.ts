import assert from 'node:assert/strict';

import { auditKey } from '../../../../src/family/extension/auditResults';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { CrateLookup } from '../extension/installedPackages';
import type { Release } from '../extension/updates';
import type { DependencyReference, ProjectSummary } from '../shared/model';

function project(
  name: string,
  packages: DependencyReference[],
  extra: Partial<ProjectSummary> = {},
): ProjectSummary {
  return {
    lock: { kind: 'read', relativePath: 'Cargo.lock', version: 4 },
    name,
    notes: [],
    packages,
    relativePath: `${name}/Cargo.toml`,
    uri: `file:///work/${name}/Cargo.toml`,
    ...extra,
  };
}

function dependency(name: string, extra: Partial<DependencyReference> = {}): DependencyReference {
  return {
    inherited: false,
    key: name,
    kind: 'runtime',
    name,
    optional: false,
    requirement: '1',
    source: 'registry',
    ...extra,
  };
}

const release = (version: string, extra: Partial<Release> = {}): Release => ({
  version,
  yanked: false,
  ...extra,
});
const found = (releases: Release[], description?: string): CrateLookup => ({
  releases,
  status: 'found',
  ...(description ? { description } : {}),
});

describe('buildInstalledPackages', () => {
  it('says no crate is sent to the advisory database until the workspace is trusted', () => {
    const [serde] = buildInstalledPackages(
      [project('a', [dependency('serde', { baseline: '1.0.0' })])],
      new Map(),
      new Map(),
      false,
      () => undefined,
      false,
    );

    assert.match(
      serde?.installs[0]?.vulnerabilityGap ?? '',
      /not trusted, so no crate is sent to the advisory database/u,
    );
  });

  it('groups every declaration of a crate under its real name, renamed ones included', () => {
    const packages = buildInstalledPackages(
      [
        project('a', [
          dependency('log', { baseline: '0.4.34', key: 'logger' }),
          dependency('serde'),
        ]),
        project('b', [
          dependency('log', { baseline: '0.3.9', requirement: '0.3' }),
          dependency('log', { baseline: '0.4.34', kind: 'development', requirement: '0.4' }),
        ]),
      ],
      new Map(),
      new Map(),
      false,
    );

    assert.deepEqual(
      packages.map((entry) => [entry.id, entry.installs.length, entry.lookup]),
      [
        ['log', 3, 'notAsked'],
        ['serde', 1, 'notAsked'],
      ],
    );
    assert.deepEqual(
      packages[0]?.installs.map(
        (install) =>
          `${install.projectName} ${install.key} ${install.kind} ${install.baseline ?? '-'}`,
      ),
      ['a logger runtime 0.4.34', 'b log runtime 0.3.9', 'b log development 0.4.34'],
    );
  });

  it('shows a description and marks a yanked baseline once the crate has been looked up', () => {
    const [serde] = buildInstalledPackages(
      [
        project('a', [dependency('serde', { baseline: '1.0.95' })]),
        project('b', [dependency('serde', { baseline: '1.0.229' })]),
      ],
      new Map([
        ['serde', found([release('1.0.95', { yanked: true }), release('1.0.229')], 'A framework')],
      ]),
      new Map(),
      false,
    );

    assert.equal(serde?.description, 'A framework');
    assert.equal(serde?.lookup, 'found');
    assert.deepEqual(
      serde?.installs.map((install) => install.yanked),
      [true, false],
    );
    assert.match(serde?.yanked ?? '', /^Yanked: 1\.0\.95 in a\./u);
  });

  it('says a crate that cannot be asked about is skipped, with the reason, never missing', () => {
    const [entry] = buildInstalledPackages(
      [project('a', [dependency('private-crate', { skippedReason: 'From the registry `x`.' })])],
      new Map([['private-crate', { status: 'notFound' }]]),
      new Map(),
      false,
    );

    assert.equal(entry?.lookup, 'skipped');
    assert.equal(entry?.lookupMessage, 'From the registry `x`.');
    assert.equal(entry?.installs[0]?.updateGap, 'From the registry `x`.');
  });

  it('marks nothing yanked and offers nothing for a declaration that was not asked about', () => {
    const [entry] = buildInstalledPackages(
      [
        project('a', [dependency('serde', { baseline: '1.0.95', skippedReason: 'Replaced.' })]),
        project('b', [dependency('serde', { baseline: '1.0.95' })]),
      ],
      new Map([['serde', found([release('1.0.95', { yanked: true }), release('1.0.229')])]]),
      new Map(),
      false,
    );

    assert.deepEqual(
      entry?.installs.map((install) => [install.yanked, install.updateVersion]),
      [
        [false, undefined],
        [true, '1.0.229'],
      ],
    );
  });

  it('carries a failed or missing lookup as it was, with the message, as a gap and not as up to date', () => {
    const packages = buildInstalledPackages(
      [
        project('a', [
          dependency('gone', { baseline: '0.1.0' }),
          dependency('flaky', { baseline: '1.0.0' }),
        ]),
      ],
      new Map<string, CrateLookup>([
        ['gone', { status: 'notFound' }],
        ['flaky', { message: 'crates.io answered 500 for flaky.', status: 'failed' }],
      ]),
      new Map(),
      false,
    );

    assert.deepEqual(
      packages.map((entry) => [
        entry.id,
        entry.lookup,
        entry.lookupMessage,
        entry.installs[0]?.updateGap,
      ]),
      [
        [
          'flaky',
          'failed',
          'crates.io answered 500 for flaky.',
          'crates.io answered 500 for flaky.',
        ],
        [
          'gone',
          'notFound',
          'gone was not found on crates.io.',
          'gone was not found on crates.io.',
        ],
      ],
    );
  });
});

describe('buildInstalledPackages, updates', () => {
  const releases = [
    release('1.0.0'),
    release('1.0.5'),
    release('1.1.0', { yanked: true }),
    release('1.2.0', { rustVersion: '1.70' }),
    release('2.0.0', { rustVersion: '1.99' }),
  ];

  it('offers the newest version, says how it is made, and what the lock alone can do', () => {
    const [entry] = buildInstalledPackages(
      [
        project('inside', [dependency('foo', { baseline: '1.0.0', requirement: '1' })]),
        project('pinned', [dependency('foo', { baseline: '1.0.0', requirement: '=1.0.0' })]),
      ],
      new Map([['foo', found(releases)]]),
      new Map(),
      false,
    );
    const [inside, pinned] = entry?.installs ?? [];

    assert.equal(inside?.updateVersion, '2.0.0');
    assert.equal(inside?.updateRoute, 'requirement');
    assert.equal(inside?.lockUpdateVersion, '1.2.0');
    assert.match(inside?.updateNote ?? '', /Needs a new requirement: 2\.0\.0 is outside 1\./u);
    assert.equal(pinned?.lockUpdateVersion, undefined);
    assert.equal(entry?.updateVersion, '2.0.0');
  });

  it('holds a project to its own rust-version, and says what it left out', () => {
    const [entry] = buildInstalledPackages(
      [
        project('old', [dependency('foo', { baseline: '1.0.0' })], { rustVersion: '1.75' }),
        project('new', [dependency('foo', { baseline: '1.0.0' })], { rustVersion: '1.100' }),
        project('none', [dependency('foo', { baseline: '1.0.0' })]),
      ],
      new Map([['foo', found(releases)]]),
      new Map(),
      false,
    );

    assert.deepEqual(
      entry?.installs.map((install) => install.updateVersion),
      ['1.2.0', '2.0.0', '2.0.0'],
    );
    assert.match(
      entry?.installs[0]?.heldBack ?? '',
      /2\.0\.0 needs Rust 1\.99, and this project declares 1\.75/u,
    );
    assert.equal(entry?.installs[1]?.heldBack, undefined);
  });

  it('offers a pre-release only when asked for', () => {
    const lookups = new Map([['foo', found([release('1.0.0'), release('1.1.0-rc.1')])]]);
    const projects = [
      project('a', [dependency('foo', { baseline: '1.0.0', requirement: '1.1.0-rc.1' })]),
    ];

    assert.equal(
      buildInstalledPackages(projects, lookups, new Map(), false)[0]?.installs[0]?.updateVersion,
      undefined,
    );
    assert.equal(
      buildInstalledPackages(projects, lookups, new Map(), true)[0]?.installs[0]?.updateVersion,
      '1.1.0-rc.1',
    );
  });

  it('says the requirement is the workspace’s when the update needs a new one', () => {
    const [entry] = buildInstalledPackages(
      [project('a', [dependency('foo', { baseline: '1.0.0', inherited: true })])],
      new Map([['foo', found(releases)]]),
      new Map(),
      false,
    );

    assert.match(entry?.installs[0]?.updateNote ?? '', /Declared in \[workspace\.dependencies\]/u);
  });

  it('marks an inherited declaration and the root’s own entry as changed through the root', () => {
    const root = project('root', [dependency('foo', { kind: 'workspace' })]);
    const member = project('m', [dependency('foo', { baseline: '1.0.0', inherited: true })], {
      workspace: { name: 'root', uri: root.uri },
    });
    const local = project('l', [dependency('bar', { inherited: true, source: 'path' })], {
      workspace: { name: 'root', uri: root.uri },
    });
    const installs = buildInstalledPackages(
      [root, member, local],
      new Map(),
      new Map(),
      false,
    ).flatMap((entry) => entry.installs);

    const byProject = new Map(installs.map((install) => [install.projectName, install]));

    assert.deepEqual(byProject.get('root')?.workspaceEntry, { key: 'foo', rootUri: root.uri });
    assert.deepEqual(byProject.get('m')?.workspaceEntry, { key: 'foo', rootUri: root.uri });
    assert.equal(byProject.get('l')?.workspaceEntry, undefined);
    assert.match(byProject.get('l')?.requirementBlockedReason ?? '', /path or git/u);
  });

  it('names why nothing was looked up: no lock, an unread lock, and says nothing yet of a crate not answered', () => {
    const [none] = buildInstalledPackages(
      [
        project('lib', [dependency('foo', { baseline: undefined as never })], {
          lock: { kind: 'none' },
        }),
      ],
      new Map(),
      new Map(),
      false,
    );
    const [unread] = buildInstalledPackages(
      [
        project(
          'app',
          [
            dependency('foo', {
              baseline: undefined as never,
              note: 'Cargo.lock does not list foo for app; run cargo update.',
            }),
          ],
          {
            lock: { kind: 'unread', reason: 'old', relativePath: 'Cargo.lock' },
          },
        ),
      ],
      new Map(),
      new Map(),
      false,
    );
    const [waiting] = buildInstalledPackages(
      [project('app', [dependency('foo', { baseline: '1.0.0' })])],
      new Map<string, CrateLookup>([['foo', { status: 'pending' }]]),
      new Map(),
      false,
    );

    assert.match(none?.installs[0]?.updateGap ?? '', /^No Cargo\.lock/u);
    assert.match(unread?.installs[0]?.updateGap ?? '', /Cargo\.lock does not list foo/u);
    assert.equal(waiting?.installs[0]?.updateGap, undefined);
    assert.equal(waiting?.installs[0]?.updateVersion, undefined);
  });

  it('offers no update, and names no gap, for a path or git crate or a workspace entry', () => {
    const packages = buildInstalledPackages(
      [
        project('a', [
          dependency('local', { source: 'path', requirement: undefined as never }),
          dependency('forked', { source: 'git' }),
          dependency('shared', { kind: 'workspace' }),
        ]),
      ],
      new Map(),
      new Map(),
      false,
    );

    for (const entry of packages) {
      assert.equal(entry.installs[0]?.updateGap, undefined, entry.id);
      assert.equal(entry.installs[0]?.updateVersion, undefined, entry.id);
    }
  });

  describe('vulnerabilities', () => {
    const finding = (id: string, extra: Record<string, unknown> = {}) => ({
      aliases: [],
      id,
      severity: 'unknown' as const,
      title: `${id} title`,
      ...extra,
    });
    const audit = (name: string, version: string, result: AuditResult): [string, AuditResult] => [
      auditKey(name, version),
      result,
    ];
    const build = (
      references: DependencyReference[],
      audits: [string, AuditResult][],
      extra: Partial<ProjectSummary> = {},
    ) =>
      buildInstalledPackages([project('a', references, extra)], new Map(), new Map(audits), false);

    it('lists what OSV found for the locked version, keeps informational ones apart, and marks the worst severity', () => {
      const [entry] = build(
        [dependency('time', { baseline: '0.1.45' })],
        [
          audit('time', '0.1.45', {
            findings: [
              finding('GHSA-1', { severity: 'low', url: 'https://example.test/1' }),
              finding('GHSA-2', { severity: 'high', cve: 'CVE-2020-26235' }),
              finding('RUSTSEC-9', { informational: 'unmaintained' }),
            ],
            status: 'checked',
            unreadable: [],
          }),
        ],
      );

      assert.deepEqual(
        entry?.installs[0]?.vulnerabilities.map((item) => item.id),
        ['GHSA-1', 'GHSA-2'],
      );
      assert.equal(entry?.installs[0]?.vulnerabilities[0]?.advisoryUrl, 'https://example.test/1');
      assert.equal(entry?.installs[0]?.vulnerabilities[1]?.cve, 'CVE-2020-26235');
      assert.deepEqual(
        entry?.installs[0]?.informational.map((item) => [item.id, item.kind]),
        [['RUSTSEC-9', 'unmaintained']],
      );
      assert.equal(entry?.highestSeverity, 'high');
      assert.match(entry?.informational ?? '', /^Unmaintained: RUSTSEC-9 title \(RUSTSEC-9\)\.$/u);
      assert.equal(entry?.installs[0]?.vulnerabilityGap, undefined);
    });

    it('does not mark a crate with only informational advisories as vulnerable', () => {
      const [entry] = build(
        [dependency('x', { baseline: '1.0.0' })],
        [
          audit('x', '1.0.0', {
            findings: [finding('RUSTSEC-1', { informational: 'unsound' })],
            status: 'checked',
            unreadable: [],
          }),
        ],
      );

      assert.equal(entry?.highestSeverity, undefined);
      assert.equal(entry?.installs[0]?.vulnerabilities.length, 0);
      assert.match(entry?.informational ?? '', /^Unsound:/u);
    });

    it('shows an advisory an audit.toml ignores, by its id or an alias, without counting it', () => {
      const audits = new Map([
        audit('time', '0.1.45', {
          findings: [
            finding('GHSA-1', { aliases: ['RUSTSEC-2020-0071'], severity: 'high' }),
            finding('GHSA-2', { severity: 'low' }),
          ],
          status: 'checked',
          unreadable: [],
        }),
      ]);
      const ignored = new Map([['RUSTSEC-2020-0071', '.cargo/audit.toml']]);
      const [entry] = buildInstalledPackages(
        [project('a', [dependency('time', { baseline: '0.1.45' })])],
        new Map(),
        audits,
        false,
        () => ignored,
      );

      assert.deepEqual(
        entry?.installs[0]?.vulnerabilities.map((item) => item.id),
        ['GHSA-2'],
      );
      assert.deepEqual(
        entry?.installs[0]?.ignoredVulnerabilities?.map((item) => [item.id, item.ignoredBy]),
        [['GHSA-1', '.cargo/audit.toml']],
      );
      assert.equal(entry?.highestSeverity, 'low', 'the ignored one is not the worst any more');
      assert.match(
        entry?.ignoredNotice ?? '',
        /GHSA-1 \(GHSA-1 title\) is ignored by \.cargo\/audit\.toml/u,
      );

      const [unignored] = buildInstalledPackages(
        [project('a', [dependency('time', { baseline: '0.1.45' })])],
        new Map(),
        audits,
        false,
      );

      assert.equal(unignored?.installs[0]?.vulnerabilities.length, 2);
      assert.equal(unignored?.ignoredNotice, undefined);
    });

    it('is silent before it is asked and says "no vulnerabilities" by nothing but an empty, checked answer', () => {
      const [waiting] = build([dependency('x', { baseline: '1.0.0' })], []);
      const [clear] = build(
        [dependency('x', { baseline: '1.0.0' })],
        [audit('x', '1.0.0', { findings: [], status: 'checked', unreadable: [] })],
      );

      assert.equal(waiting?.installs[0]?.vulnerabilityGap, undefined);
      assert.equal(clear?.installs[0]?.vulnerabilityGap, undefined);
      assert.deepEqual(clear?.installs[0]?.vulnerabilities, []);
    });

    it('names every reason a crate was not checked, and never calls it clear', () => {
      const packages = build(
        [
          dependency('local', { source: 'path' }),
          dependency('forked', { source: 'git' }),
          dependency('private-crate', { baseline: '1.0.0', skippedReason: 'From `x`.' }),
          dependency('unlocked'),
          dependency('failed', { baseline: '1.0.0' }),
          dependency('big', { baseline: '1.0.0' }),
          dependency('odd', { baseline: '1.0.0' }),
        ],
        [
          audit('failed', '1.0.0', { message: 'HTTP 500', status: 'failed' }),
          audit('big', '1.0.0', { status: 'incomplete' }),
          audit('odd', '1.0.0', {
            findings: [],
            status: 'checked',
            unreadable: ['RUSTSEC-2020-0001 (not a record)'],
          }),
        ],
      );
      const gap = (id: string) =>
        packages.find((entry) => entry.id === id)?.installs[0]?.vulnerabilityGap;

      assert.match(gap('local') ?? '', /path or git crate/u);
      assert.match(gap('forked') ?? '', /path or git crate/u);
      assert.equal(gap('private-crate'), 'From `x`.');
      assert.match(gap('unlocked') ?? '', /./u);
      assert.match(gap('failed') ?? '', /could not be fetched: HTTP 500/u);
      assert.match(gap('big') ?? '', /more advisories/u);
      assert.match(gap('odd') ?? '', /RUSTSEC-2020-0001/u);
    });

    it('names no gap for a workspace entry', () => {
      const [entry] = build([dependency('shared', { kind: 'workspace' })], []);

      assert.equal(entry?.installs[0]?.vulnerabilityGap, undefined);
    });
  });
});
