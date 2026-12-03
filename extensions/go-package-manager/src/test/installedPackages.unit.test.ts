import assert from 'node:assert/strict';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { ModuleLookup } from '../extension/installedPackages';
import { discoverProjects } from '../extension/projects';
import { memoryFiles } from './support/files';

const FOUND = {
  goLines: new Map<string, string>(),
  retractions: [] as { high: string; low: string }[],
  status: 'found' as const,
  versions: [],
};

describe('buildInstalledPackages', () => {
  const discover = async () =>
    (
      await discoverProjects(
        memoryFiles({
          'a/go.mod':
            'module example.test/a\nrequire (\n\texample.test/alpha v1.2.0\n\texample.test/beta v0.1.0\n)\n',
          'b/go.mod': 'module example.test/b\nrequire example.test/alpha v1.0.0\n',
        }),
      )
    ).projects;

  it('groups the requirements of every project by module path, in order', async () => {
    const packages = buildInstalledPackages(await discover(), new Map());

    assert.deepEqual(
      packages.map((item) => [item.id, item.installs.map((install) => install.baseline)]),
      [
        ['example.test/alpha', ['v1.2.0', 'v1.0.0']],
        ['example.test/beta', ['v0.1.0']],
      ],
    );
    assert.deepEqual(
      packages.map((item) => item.lookup),
      ['notAsked', 'notAsked'],
    );
    assert.ok(
      packages.every((item) =>
        item.installs.every((install) => install.vulnerabilities.length === 0),
      ),
    );
  });

  it('carries what a lookup found: a deprecation, a failure, a skip, a missing module', async () => {
    const lookups = new Map<string, ModuleLookup>([
      ['example.test/alpha', { ...FOUND, deprecated: 'use beta' }],
      ['example.test/beta', { message: 'It is private (GOPRIVATE).', status: 'skipped' }],
    ]);
    const [alpha, beta] = buildInstalledPackages(await discover(), lookups);

    assert.equal(alpha?.deprecated, 'use beta');
    assert.equal(beta?.lookup, 'skipped');
    assert.equal(beta?.lookupMessage, 'It is private (GOPRIVATE).');

    const missing = buildInstalledPackages(
      await discover(),
      new Map<string, ModuleLookup>([['example.test/alpha', { status: 'notFound' }]]),
    );

    assert.match(missing[0]?.lookupMessage ?? '', /not found in the module proxy/u);
  });

  describe('with the checks', () => {
    const files = {
      'a/go.mod':
        'module example.test/a\ngo 1.21\nrequire (\n\texample.test/alpha v1.0.0\n\texample.test/beta v1.0.0\n\texample.test/gamma v1.0.0\n\texample.test/pseudo v0.0.0-20240102030405-abcdef123456\n\texample.test/replaced v1.0.0\n)\nreplace example.test/replaced => ../x\nexclude example.test/alpha v1.2.0\n',
    };
    const found = (versions: string[], extra: Partial<typeof FOUND> = {}) => ({
      ...FOUND,
      goLines: new Map([['v1.3.0', '1.23']]),
      versions,
      ...extra,
    });
    const lookups = new Map<string, ModuleLookup>([
      ['example.test/alpha', found(['v1.3.0', 'v1.2.0', 'v1.0.0'])],
      [
        'example.test/beta',
        found(['v1.0.0'], { retractions: [{ high: 'v1.0.0', low: 'v1.0.0' }] }),
      ],
      ['example.test/gamma', { message: 'It is private (GOPRIVATE).', status: 'skipped' }],
      ['example.test/replaced', found(['v1.1.0'])],
    ]);
    const finding = {
      aliases: ['CVE-2024-1'],
      id: 'GHSA-aaaa-bbbb-cccc',
      severity: 'high' as const,
      title: 'Bad',
      url: 'https://example.test/advisory',
    };
    const audits = new Map<string, AuditResult>([
      [
        auditKey('example.test/alpha', 'v1.0.0'),
        { findings: [finding], status: 'checked', unreadable: [] },
      ],
      [
        auditKey('example.test/beta', 'v1.0.0'),
        { findings: [], status: 'checked', unreadable: ['GO-2022-1'] },
      ],
    ]);

    // An untrusted workspace is never audited, so it has no results to read.
    const build = async (trusted = true) =>
      buildInstalledPackages(
        (await discoverProjects(memoryFiles(files))).projects,
        lookups,
        trusted ? audits : new Map(),
        false,
        trusted,
      );

    it('offers the highest allowed version, saying it raises the go line, and skips an excluded one', async () => {
      const alpha = (await build()).find((item) => item.id === 'example.test/alpha');

      assert.equal(alpha?.installs[0]?.updateVersion, 'v1.3.0');
      assert.match(alpha?.installs[0]?.updateNote ?? '', /from 1\.21 to 1\.23/u);
      assert.equal(alpha?.updateVersion, 'v1.3.0');
    });

    it('reports the advisories that affect the version, with the worst severity', async () => {
      const alpha = (await build()).find((item) => item.id === 'example.test/alpha');

      assert.equal(alpha?.highestSeverity, 'high');
      assert.deepEqual(
        alpha?.installs[0]?.vulnerabilities.map((entry) => [
          entry.id,
          entry.cve,
          entry.advisoryUrl,
        ]),
        [['GHSA-aaaa-bbbb-cccc', undefined, 'https://example.test/advisory']],
      );
    });

    it('names a retracted baseline, and what it could not check, instead of calling it clean', async () => {
      const packages = await build();
      const beta = packages.find((item) => item.id === 'example.test/beta');

      assert.equal(beta?.installs[0]?.retracted, true);
      assert.match(beta?.retracted ?? '', /^Retracted: v1\.0\.0 in example\.test\/a/u);
      assert.match(beta?.installs[0]?.vulnerabilityGap ?? '', /GO-2022-1/u);
      assert.deepEqual(beta?.installs[0]?.vulnerabilities, []);
    });

    it('leaves a gap, never "up to date", for a private, replaced or unasked module', async () => {
      const packages = await build();
      const by = (id: string) => packages.find((item) => item.id === id)?.installs[0];

      assert.match(by('example.test/gamma')?.updateGap ?? '', /private/u);
      assert.match(by('example.test/gamma')?.vulnerabilityGap ?? '', /advisory database/u);
      assert.match(by('example.test/replaced')?.updateGap ?? '', /replaced/u);
      assert.equal(by('example.test/replaced')?.updateVersion, undefined);
      assert.equal(by('example.test/pseudo')?.updateVersion, undefined);
    });

    it('does not check a commit for vulnerabilities, and says why in words that fit', async () => {
      const gap = (await build()).find((item) => item.id === 'example.test/pseudo')?.installs[0]
        ?.vulnerabilityGap;

      assert.match(gap ?? '', /pseudo-version, a commit/u);
      assert.match(gap ?? '', /advisory names the releases that fix it/u);
      assert.doesNotMatch(gap ?? '', /not compared with a release/u);
    });

    it('says an untrusted workspace sent nothing to the advisory database', async () => {
      const packages = await build(false);
      const gapOf = (id: string) =>
        packages.find((item) => item.id === id)?.installs[0]?.vulnerabilityGap;

      assert.match(gapOf('example.test/alpha') ?? '', /not trusted/u);
      assert.match(gapOf('example.test/beta') ?? '', /not trusted/u);
      assert.ok(
        packages.every((item) =>
          item.installs.every((install) => install.vulnerabilities.length === 0),
        ),
      );
      assert.equal(
        (await build(true)).find((item) => item.id === 'example.test/alpha')?.installs[0]
          ?.vulnerabilityGap,
        undefined,
      );
    });
  });
});

describe('what a change may do to each requirement', () => {
  const FILES = {
    'a/go.mod':
      'module example.test/a\ngo 1.21\nrequire (\n\texample.test/alpha v1.0.0\n\texample.test/replaced v1.0.0\n)\nreplace example.test/replaced => ../x\n',
    'a/go.sum': 'example.test/alpha v1.0.0 h1:AAAA=\nexample.test/alpha v1.0.0/go.mod h1:BBBB=\n',
    'b/go.mod': 'module example.test/b\nrequire example.test/alpha v1.2.0\n',
    'c/go.mod': 'module example.test/c\nrequire example.test/alpha v1.0.0\n',
    'c/vendor/modules.txt': '# example.test/alpha v1.0.0\n',
  };
  const lookups = new Map<string, ModuleLookup>([
    [
      'example.test/alpha',
      {
        ...FOUND,
        goLines: new Map([['v1.3.0', '1.99']]),
        versions: ['v1.3.0', 'v1.2.0', 'v1.0.0'],
      },
    ],
  ]);
  const build = async (installedGo?: string) =>
    buildInstalledPackages(
      (await discoverProjects(memoryFiles(FILES))).projects,
      lookups,
      new Map(),
      false,
      true,
      installedGo,
    );
  const install = async (id: string, project: string, installedGo?: string) =>
    (await build(installedGo))
      .find((item) => item.id === id)
      ?.installs.find((entry) => entry.projectName === `example.test/${project}`);

  it('blocks Install and Update where there are no hashes, where the folder is vendored, and where a replace decides', async () => {
    assert.equal((await install('example.test/alpha', 'a'))?.changeBlockedReason, undefined);
    assert.match(
      (await install('example.test/alpha', 'b'))?.changeBlockedReason ?? '',
      /No go\.sum/u,
    );
    assert.match((await install('example.test/alpha', 'c'))?.changeBlockedReason ?? '', /vendor/u);
    assert.match(
      (await install('example.test/replaced', 'a'))?.changeBlockedReason ?? '',
      /replace/u,
    );
  });

  it('blocks Uninstall only for a vendored folder and a replace, not for missing hashes', async () => {
    assert.equal((await install('example.test/alpha', 'b'))?.removeBlockedReason, undefined);
    assert.match((await install('example.test/alpha', 'c'))?.removeBlockedReason ?? '', /vendor/u);
    assert.match(
      (await install('example.test/replaced', 'a'))?.removeBlockedReason ?? '',
      /replace/u,
    );
  });

  it('says an update needs a newer Go than the one found, and only once the Go is known', async () => {
    assert.equal((await install('example.test/alpha', 'a'))?.updateBlockedReason, undefined);
    assert.match(
      (await install('example.test/alpha', 'a', '1.24.7'))?.updateBlockedReason ?? '',
      /needs Go 1\.99.*1\.24\.7.*GOTOOLCHAIN=local/u,
    );
    assert.equal(
      (await install('example.test/alpha', 'a', '1.99.1'))?.updateBlockedReason,
      undefined,
    );
    assert.equal(
      (await install('example.test/alpha', 'a', 'not a go version'))?.updateBlockedReason,
      undefined,
    );
  });

  it('names what Consolidate would do to the module and to each project', async () => {
    const alpha = (await build()).find((item) => item.id === 'example.test/alpha');

    assert.deepEqual(alpha?.consolidation, { kind: 'needed', version: 'v1.2.0' });
    assert.deepEqual(
      alpha?.installs.map((entry) => [entry.projectName, entry.consolidation?.kind]),
      [
        ['example.test/a', 'move'],
        ['example.test/b', undefined],
        ['example.test/c', 'move'],
      ],
    );
  });
});

describe('a requirement pinned to a commit', () => {
  const COMMIT = 'v1.0.1-0.20230102030405-abcdef123456';
  const discover = async (
    go = 'module example.test/a\ngo 1.21\nrequire example.test/pin %COMMIT%\n',
  ) =>
    (await discoverProjects(memoryFiles({ 'a/go.mod': go.replace('%COMMIT%', COMMIT) }))).projects;
  const found = (extra: Partial<typeof FOUND> & { times?: ReadonlyMap<string, string> } = {}) => ({
    ...FOUND,
    versions: ['v1.3.0', 'v1.2.0'],
    ...extra,
  });
  const only = async (lookup: ModuleLookup | undefined) => {
    const packages = buildInstalledPackages(
      await discover(),
      lookup ? new Map([['example.test/pin', lookup]]) : new Map(),
    );

    return { install: packages[0]?.installs[0], package: packages[0] };
  };

  it('is offered the release Go would offer, with what the pin is, and no gap', async () => {
    const { install, package: entry } = await only(
      found({ times: new Map([['v1.3.0', '2023-07-01T00:00:00Z']]) }),
    );

    assert.equal(install?.pseudo, true);
    assert.equal(install?.updateVersion, 'v1.3.0');
    assert.equal(entry?.updateVersion, 'v1.3.0');
    assert.equal(install?.updateGap, undefined);
    assert.match(install?.updateNote ?? '', /commit made on 2023-01-02/u);
  });

  it('is offered nothing, and no gap, when the release is older than the commit', async () => {
    const { install } = await only(found({ times: new Map([['v1.3.0', '2022-07-01T00:00:00Z']]) }));

    assert.equal(install?.updateVersion, undefined);
    assert.equal(install?.updateGap, undefined);
  });

  it('says the date was not read, rather than that nothing is newer, when it was not', async () => {
    for (const times of [undefined, new Map<string, string>()]) {
      const { install } = await only(found(times ? { times } : {}));

      assert.equal(install?.updateVersion, undefined);
      assert.match(install?.updateGap ?? '', /date for v1\.3\.0 could not be read/u);
    }
  });

  it('has the lookup’s own words when the module could not be looked up', async () => {
    assert.equal(
      (await only({ message: 'It is private (GOPRIVATE).', status: 'skipped' })).install?.updateGap,
      'It is private (GOPRIVATE).',
    );
    assert.equal(
      (await only({ message: 'Timed out.', status: 'failed' })).install?.updateGap,
      'Timed out.',
    );
    assert.match(
      (await only({ status: 'notFound' })).install?.updateGap ?? '',
      /does not have this module/u,
    );
  });

  it('says nothing while the lookup is pending or has not been made', async () => {
    assert.equal((await only({ status: 'pending' })).install?.updateGap, undefined);
    assert.equal((await only(undefined)).install?.updateGap, undefined);
  });

  it('is left alone when a module with no release can be compared with nothing', async () => {
    const { install } = await only(found({ times: new Map(), versions: [] }));

    assert.equal(install?.updateVersion, undefined);
    assert.equal(install?.updateGap, undefined);
  });

  it('keeps what a replace says, and is not compared when it is replaced', async () => {
    const projects = await discover(
      'module example.test/a\ngo 1.21\nrequire example.test/pin %COMMIT%\nreplace example.test/pin => ../x\n',
    );
    const { installs } = buildInstalledPackages(
      projects,
      new Map([
        ['example.test/pin', found({ times: new Map([['v1.3.0', '2023-07-01T00:00:00Z']]) })],
      ]),
    )[0] ?? { installs: [] };

    assert.equal(installs[0]?.updateVersion, undefined);
    assert.match(installs[0]?.updateGap ?? '', /replaced/u);
  });
});
