import assert from 'node:assert/strict';

import type { Advisory } from '../extension/advisories';
import { buildInstalledPackages } from '../extension/installedPackages';
import { failedLookup, NOT_ON_PACKAGIST } from '../extension/lookups';
import type { PackageLookup } from '../extension/lookups';
import type { PackageRelease } from '../extension/packagist';
import type { InstalledPackage, PackageInstall, ProjectSummary } from '../shared/model';
import { dependency, locked, projectOf } from './support/projects';

const release = (version: string, overrides: Partial<PackageRelease> = {}): PackageRelease => ({
  keywords: [],
  license: [],
  requirements: [],
  version,
  ...overrides,
});

function foundWith(
  versions: readonly string[],
  extra: Partial<PackageLookup> = {},
  releases: Partial<PackageRelease> = {},
): PackageLookup {
  return {
    onPackagist: true,
    releases: versions.map((version) => release(version, releases)),
    status: 'found',
    ...extra,
  };
}

const advisory = (
  id: string,
  affectedVersions: string,
  severity: Advisory['severity'],
): Advisory => ({
  affectedVersions,
  id,
  severity,
  title: `Advisory ${id}`,
});

function build(
  projects: readonly ProjectSummary[],
  lookups: Record<string, PackageLookup> = {},
  includePrerelease = false,
): InstalledPackage[] {
  return buildInstalledPackages(projects, new Map(Object.entries(lookups)), includePrerelease);
}

const only = (packages: readonly InstalledPackage[]): InstalledPackage => {
  assert.equal(packages.length, 1);
  return packages[0] as InstalledPackage;
};
const install = (installed: InstalledPackage, index = 0): PackageInstall =>
  installed.installs[index] as PackageInstall;

describe('buildInstalledPackages', () => {
  it('groups every project’s declaration of a package, in name order', () => {
    const packages = build([
      projectOf('app', [locked('psr/log', '3.0.2'), locked('monolog/monolog', '3.12.1')]),
      projectOf('lib', [dependency('monolog/monolog', { constraint: '^3.5' })]),
    ]);

    assert.deepEqual(
      packages.map((entry) => [entry.id, entry.installs.map((one) => one.projectName)]),
      [
        ['monolog/monolog', ['app', 'lib']],
        ['psr/log', ['app']],
      ],
    );
  });

  it('carries what blocks a change to the install, and nothing else', () => {
    const packages = build([
      projectOf('app', [
        locked('psr/log', '3.0.2', { changeBlockedReason: 'Declared twice.' }),
        locked('monolog/monolog', '3.12.1'),
      ]),
    ]);

    assert.deepEqual(
      packages.map((entry) => [entry.id, install(entry).changeBlockedReason]),
      [
        ['monolog/monolog', undefined],
        ['psr/log', 'Declared twice.'],
      ],
    );
  });

  describe('before Packagist has answered', () => {
    it('says the lookup is pending and claims neither an update nor a gap', () => {
      const entry = only(build([projectOf('app', [locked('psr/log', '3.0.2')])]));

      assert.equal(entry.lookup, 'pending');
      assert.equal(entry.updateVersion, undefined);
      assert.equal(install(entry).updateGap, undefined);
      assert.equal(install(entry).vulnerabilityGap, undefined);
      assert.deepEqual(install(entry).vulnerabilities, []);
    });
  });

  describe('updates', () => {
    it('offers the highest newer stable release for the locked version', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.2.0')])], {
          'a/x': foundWith(['2.0.0-beta1', '1.4.0', '1.2.0', '1.9.0', '1.1.0']),
        }),
      );

      assert.equal(entry.lookup, 'found');
      assert.equal(entry.updateVersion, '1.9.0');
      assert.equal(install(entry).updateVersion, '1.9.0');
    });

    it('offers pre-releases only when asked, or when the lock is already on one', () => {
      const lookups = { 'a/x': foundWith(['2.0.0-beta1', '1.2.0']) };
      const stable = projectOf('app', [locked('a/x', '1.2.0')]);
      const beta = projectOf('app', [locked('a/x', '1.2.0-beta1', { constraint: '@beta' })]);

      assert.equal(only(build([stable], lookups)).updateVersion, undefined);
      assert.equal(only(build([stable], lookups, true)).updateVersion, '2.0.0-beta1');
      assert.equal(only(build([beta], lookups)).updateVersion, '2.0.0-beta1');
    });

    it('says when the update needs a new constraint, and says nothing when it fits', () => {
      const lookups = { 'a/x': foundWith(['2.0.0', '1.9.0', '1.2.0']) };
      const outside = only(
        build([projectOf('app', [locked('a/x', '1.2.0', { constraint: '^1.0' })])], lookups),
      );
      const inside = only(
        build(
          [projectOf('app', [locked('a/x', '1.2.0', { constraint: '^1.0 || ^2.0' })])],
          lookups,
        ),
      );

      assert.equal(install(outside).updateNote, 'Needs a new constraint: 2.0.0 is outside ^1.0.');
      assert.equal(install(inside).updateVersion, '2.0.0');
      assert.equal(install(inside).updateNote, undefined);
    });

    it('says how the update is made, so a bulk update can leave out what needs a constraint', () => {
      const lookups = { 'a/x': foundWith(['2.0.0', '1.2.0']) };
      const route = (constraint: string): string | undefined =>
        install(only(build([projectOf('app', [locked('a/x', '1.2.0', { constraint })])], lookups)))
          .updateRoute;

      assert.equal(route('^1.0'), 'constraint');
      assert.equal(route('^1.0 || ^2.0'), 'lock');
      assert.equal(route('^1.0@beta'), 'unknown');
      assert.equal(
        install(only(build([projectOf('app', [locked('a/x', '2.0.0')])], lookups))).updateRoute,
        undefined,
      );
    });

    it('still offers an update from a stale lock, which is its baseline', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.9.0', { constraint: '^2.0' })])], {
          'a/x': foundWith(['2.1.0', '1.9.0']),
        }),
      );

      assert.equal(install(entry).updateVersion, '2.1.0');
    });

    it('takes the highest update of the installs for the package', () => {
      const entry = only(
        build(
          [
            projectOf('a', [locked('a/x', '1.0.0')]),
            projectOf('b', [locked('a/x', '2.0.0-beta1', { constraint: '@beta' })]),
          ],
          { 'a/x': foundWith(['2.0.0-beta2', '1.5.0', '1.0.0', '2.0.0-beta1']) },
        ),
      );

      assert.deepEqual(
        entry.installs.map((one) => one.updateVersion),
        ['1.5.0', '2.0.0-beta2'],
      );
      assert.equal(entry.updateVersion, '2.0.0-beta2');
    });

    it('offers nothing when the lock is already on the newest release', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.9.0')])], {
          'a/x': foundWith(['1.9.0', '1.0.0']),
        }),
      );

      assert.equal(entry.updateVersion, undefined);
      assert.equal(install(entry).updateGap, undefined);
    });
  });

  describe('what could not be checked', () => {
    it('gives a project without a lockfile no update and says why, never calling it up to date', () => {
      const entry = only(
        build([projectOf('lib', [dependency('a/x', { constraint: '^1.0' })], { hasLock: false })], {
          'a/x': foundWith(['2.0.0', '1.0.0']),
        }),
      );

      assert.equal(install(entry).updateVersion, undefined);
      assert.match(install(entry).updateGap ?? '', /No composer\.lock/u);
      assert.equal(install(entry).vulnerabilityGap, install(entry).updateGap);
    });

    it('explains a branch, an alias, a local path and a package the lock lacks by their own notes', () => {
      const notes = {
        'a/alias': 'Locked through an inline alias, so its version cannot be ordered.',
        'a/branch': 'Locked to dev-main, a branch rather than a release.',
        'a/local': 'Installed from a local path, so there is no release to compare.',
        'a/missing': 'composer.lock does not list this package; run composer update.',
      };
      const packages = build(
        [
          projectOf(
            'app',
            Object.entries(notes).map(([name, note]) => dependency(name, { note })),
          ),
        ],
        Object.fromEntries(Object.keys(notes).map((name) => [name, foundWith(['9.0.0'])])),
      );

      for (const entry of packages) {
        assert.equal(install(entry).updateGap, notes[entry.id as keyof typeof notes], entry.id);
        assert.equal(install(entry).updateVersion, undefined, entry.id);
      }
    });

    it('does not use Packagist for an install in a project that has switched it off', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.0.0')], { packagistDisabled: true })], {
          'a/x': foundWith(['2.0.0', '1.0.0']),
        }),
      );

      assert.equal(install(entry).updateVersion, undefined);
      assert.match(install(entry).updateGap ?? '', /Packagist is switched off/u);
    });

    it('leaves a package a private repository supplied unchecked for vulnerabilities, and says so', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.0.0')])], {
          'a/x': foundWith(['2.0.0', '1.0.0'], { from: ['acme'], onPackagist: false }),
        }),
      );

      assert.equal(install(entry).updateVersion, '2.0.0');
      assert.equal(install(entry).vulnerabilities.length, 0);
      assert.match(
        install(entry).vulnerabilityGap ?? '',
        /Supplied by acme, which this manager reads no advisories from/u,
      );
    });

    it('carries what a missing, skipped or failed lookup said, onto each install it affects', () => {
      const projects = [
        projectOf('app', [
          locked('a/gone', '1.0.0'),
          locked('a/skip', '1.0.0'),
          locked('a/down', '1.0.0'),
        ]),
      ];
      const packages = build(projects, {
        'a/down': failedLookup('Packagist answered 503 for a/down.'),
        'a/gone': { message: NOT_ON_PACKAGIST, releases: [], status: 'notFound' },
        'a/skip': {
          message:
            'It may come from vcs repository 1 (vcs repositories cannot be queried without Composer).',
          releases: [],
          status: 'skipped',
        },
      });
      const by = Object.fromEntries(packages.map((entry) => [entry.id, entry]));

      assert.equal(by['a/gone']?.lookup, 'notFound');
      assert.equal(by['a/skip']?.lookup, 'skipped');
      assert.equal(by['a/down']?.lookup, 'failed');
      assert.match(
        install(by['a/gone'] as InstalledPackage).updateGap ?? '',
        /Not found on Packagist/u,
      );
      assert.match(install(by['a/skip'] as InstalledPackage).updateGap ?? '', /vcs/u);
      assert.match(install(by['a/down'] as InstalledPackage).updateGap ?? '', /answered 503/u);
      assert.match(
        install(by['a/down'] as InstalledPackage).vulnerabilityGap ?? '',
        /answered 503/u,
      );
    });

    it('checks the installs it can, in a package that is unchecked in another project', () => {
      const entry = only(
        build(
          [
            projectOf('app', [locked('a/x', '1.0.0')]),
            projectOf('lib', [dependency('a/x')], { hasLock: false }),
          ],
          { 'a/x': foundWith(['1.5.0', '1.0.0']) },
        ),
      );

      assert.equal(install(entry, 0).updateVersion, '1.5.0');
      assert.equal(install(entry, 0).updateGap, undefined);
      assert.match(install(entry, 1).updateGap ?? '', /No composer\.lock/u);
    });
  });

  describe('vulnerabilities', () => {
    const advisories = [
      advisory('LOW', '<1.5.0', 'low'),
      advisory('CRIT', '>=1.0.0,<1.2.0', 'critical'),
      advisory('NEW', '>=2.0.0', 'high'),
    ];

    it('lists the advisories whose affected versions include the locked version, most severe first', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.1.0')])], {
          'a/x': foundWith(['1.1.0'], { advisories }),
        }),
      );

      assert.deepEqual(
        install(entry).vulnerabilities.map((one) => [one.id, one.severity]),
        [
          ['CRIT', 'critical'],
          ['LOW', 'low'],
        ],
      );
      assert.equal(entry.highestSeverity, 'critical');
      assert.equal(install(entry).vulnerabilityGap, undefined);
    });

    it('re-checks each install against its own locked version', () => {
      const entry = only(
        build(
          [projectOf('old', [locked('a/x', '1.1.0')]), projectOf('new', [locked('a/x', '1.6.0')])],
          { 'a/x': foundWith(['1.6.0', '1.1.0'], { advisories }) },
        ),
      );

      assert.deepEqual(
        entry.installs.map((one) => one.vulnerabilities.map((found) => found.id)),
        [['CRIT', 'LOW'], []],
      );
    });

    it('is not vulnerable when Packagist reports none, and says nothing is unchecked', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.1.0')])], {
          'a/x': foundWith(['1.1.0'], { advisories: [] }),
        }),
      );

      assert.deepEqual(install(entry).vulnerabilities, []);
      assert.equal(entry.highestSeverity, undefined);
      assert.equal(install(entry).vulnerabilityGap, undefined);
    });

    it('names a failed advisory request as the reason, and still offers updates', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.1.0')])], {
          'a/x': foundWith(['1.5.0', '1.1.0'], {
            auditError: 'Packagist answered 503 for the security advisories.',
          }),
        }),
      );

      assert.match(
        install(entry).vulnerabilityGap ?? '',
        /Advisories could not be fetched: Packagist answered 503/u,
      );
      assert.deepEqual(install(entry).vulnerabilities, []);
      assert.equal(install(entry).updateVersion, '1.5.0');
      assert.equal(install(entry).updateGap, undefined);
    });

    it('reports what it could read and names the advisories it could not', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.1.0')])], {
          'a/x': foundWith(['1.1.0'], {
            advisories: [advisory('GOOD', '<2.0.0', 'high'), advisory('ODD', 'dev-main', 'high')],
          }),
        }),
      );

      assert.deepEqual(
        install(entry).vulnerabilities.map((one) => one.id),
        ['GOOD'],
      );
      assert.match(
        install(entry).vulnerabilityGap ?? '',
        /Could not read the affected versions of ODD/u,
      );
    });

    it('does not check a package whose advisories have not been asked for yet', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.1.0')])], { 'a/x': foundWith(['1.1.0']) }),
      );

      assert.deepEqual(install(entry).vulnerabilities, []);
      assert.equal(install(entry).vulnerabilityGap, undefined);
    });

    it('never shows advisories for an install it could not compare', () => {
      const entry = only(
        build([projectOf('lib', [dependency('a/x')], { hasLock: false })], {
          'a/x': foundWith(['1.1.0'], { advisories }),
        }),
      );

      assert.deepEqual(install(entry).vulnerabilities, []);
      assert.match(install(entry).vulnerabilityGap ?? '', /No composer\.lock/u);
    });
  });

  describe('abandonment', () => {
    it('shows what Packagist says now, which the lock may not know yet', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.0.0')])], {
          'a/x': foundWith(['1.0.0'], {}, { abandoned: 'a/y' }),
        }),
      );

      assert.equal(entry.abandoned, 'Abandoned; use a/y instead.');
    });

    it('keeps the lock’s notice when Packagist has not been reached', () => {
      const entry = only(
        build([
          projectOf('app', [
            locked('a/x', '1.0.0', { abandoned: 'Abandoned; no replacement is suggested.' }),
          ]),
        ]),
      );

      assert.equal(entry.abandoned, 'Abandoned; no replacement is suggested.');
    });

    it('still offers an abandoned package its newest release', () => {
      const entry = only(
        build([projectOf('app', [locked('a/x', '1.0.0')])], {
          'a/x': foundWith(['1.1.0', '1.0.0'], {}, { abandoned: true }),
        }),
      );

      assert.equal(entry.abandoned, 'Abandoned; no replacement is suggested.');
      assert.equal(entry.updateVersion, '1.1.0');
    });
  });
});

describe('consolidation', () => {
  it('is proposed on the constraint with the highest lower bound, and not for constraints that mean the same', () => {
    const [differs] = build([
      projectOf('app', [locked('a/x', '1.0.0', { constraint: '^1.2' })]),
      projectOf('lib', [locked('a/x', '1.6.0', { constraint: '^1.6' })]),
    ]);
    const [agrees] = build([
      projectOf('app', [locked('a/x', '1.6.0', { constraint: '^1.6' })]),
      projectOf('lib', [locked('a/x', '1.6.0', { constraint: '~1.6' })]),
    ]);

    assert.deepEqual(differs?.consolidation, { constraint: '^1.6', kind: 'needed' });
    assert.equal(agrees?.consolidation, undefined);
  });

  it('says on each install whether it would move, so no list works that out again', () => {
    const [entry] = build([
      projectOf('app', [locked('a/x', '1.2.0', { constraint: '^1.2' })]),
      projectOf('lib', [locked('a/x', '1.6.0', { constraint: '^1.6' })]),
    ]);

    assert.deepEqual(
      entry?.installs.map((install) => [install.projectName, install.consolidation]),
      [
        ['app', { constraint: '^1.6', kind: 'move' }],
        ['lib', undefined],
      ],
    );
  });

  it('is not a question for a package in one project', () => {
    assert.equal(
      build([projectOf('app', [locked('a/x', '1.0.0', { constraint: '^1.2' })])])[0]?.consolidation,
      undefined,
    );
  });

  it('names the package as left out when a constraint cannot be compared, and does not guess', () => {
    const [entry] = build([
      projectOf('app', [locked('a/x', '1.0.0', { constraint: '^7.4 || ^8.0' })]),
      projectOf('lib', [locked('a/x', '1.6.0', { constraint: '^8.1' })]),
    ]);

    assert.equal(entry?.consolidation?.kind, 'unavailable');
  });
});
