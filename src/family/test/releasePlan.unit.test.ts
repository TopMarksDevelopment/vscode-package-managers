import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  formatPlan,
  isPreRelease,
  main,
  askOpenVsx,
  checkOpenVsxNamespace,
  marketplaceQuery,
  openVsxQuery,
  parsePublishFlag,
  parseReleaseFlag,
  readMarketplace,
  readOpenVsx,
  releasePlan,
  type Extension,
  type MarketplaceVersion,
} from '../../../scripts/release-plan.mjs';

const ROOT = path.join(__dirname, '..', '..', '..');
const PUBLISHER = 'TopMarksDevelopment';
const CONTAINER = `${PUBLISHER}.top-marks-package-managers`;

const container = (version: string): Extension => ({
  id: CONTAINER,
  name: 'top-marks-package-managers',
  version,
  dependencies: [],
});

const manager = (name: string, version: string): Extension => ({
  id: `${PUBLISHER}.top-marks-${name}-package-manager`,
  name: `top-marks-${name}-package-manager`,
  version,
  dependencies: [CONTAINER],
});

/** A registry's versions by ID, as `readMarketplace` keys them; `-pre` marks a pre-release. */
function registry(
  entries: Record<string, readonly string[]> = {},
): Map<string, MarketplaceVersion[]> {
  return new Map(
    Object.entries(entries).map(([id, versions]) => [
      id.toLowerCase(),
      versions.map((version) => ({
        version: version.replace(/-pre$/u, ''),
        preRelease: version.endsWith('-pre'),
      })),
    ]),
  );
}

/**
 * A plan where both registries have `published`, unless Open VSX is given its own. By default Open
 * VSX also has an old pre-release of every extension it would otherwise lack, as it must have one
 * before trusted publishing can publish there; the tests of the Marketplace's rules are not about
 * that.
 */
function plan(
  extensions: readonly Extension[],
  published: Record<string, readonly string[]> = {},
  releasePrerelease?: boolean,
  publishing = true,
  openVsx?: Record<string, readonly string[]>,
) {
  const ids = extensions.flatMap(({ id, dependencies }) => [id, ...dependencies]);
  const openVsxVersions =
    openVsx ?? Object.fromEntries(ids.map((id) => [id, published[id] ?? ['0.0.1-pre']]));

  return releasePlan({
    extensions,
    published: { marketplace: registry(published), openVsx: registry(openVsxVersions) },
    releasePrerelease,
    publishing,
  });
}

describe('the release plan', () => {
  it('reads an odd minor as a pre-release and an even minor as a release', () => {
    assert.equal(isPreRelease('x', '0.1.0'), true);
    assert.equal(isPreRelease('x', '0.3.7'), true);
    assert.equal(isPreRelease('x', '0.2.0'), false);
    assert.equal(isPreRelease('x', '1.0.4'), false);
    assert.equal(isPreRelease('x', '2.11.0'), true);
    assert.throws(
      () => isPreRelease('x', '0.1.0-rc.1'),
      /x is at 0\.1\.0-rc\.1.*major\.minor\.patch/u,
    );
    assert.throws(() => isPreRelease('x', '0.1'), /major\.minor\.patch/u);
  });

  it('publishes everything, container first, on a first release', () => {
    const {
      publish,
      marketplace: { unchanged },
    } = plan([manager('nuget', '0.1.0'), container('0.1.0')]);

    assert.deepEqual(
      publish.map(({ file, preRelease }) => [file, preRelease]),
      [
        ['top-marks-package-managers-0.1.0.vsix', true],
        ['top-marks-nuget-package-manager-0.1.0.vsix', true],
      ],
    );
    assert.deepEqual(unchanged, []);
  });

  it('leaves out an extension whose exact version the Marketplace already has', () => {
    const {
      publish,
      marketplace: { unchanged },
    } = plan([container('0.1.0'), manager('nuget', '0.1.1'), manager('dart', '0.1.0')], {
      [CONTAINER]: ['0.1.0-pre'],
      [manager('nuget', '').id]: ['0.1.0-pre'],
      [manager('dart', '').id]: ['0.1.0-pre'],
    });

    assert.deepEqual(
      publish.map(({ name, version }) => `${name} ${version}`),
      ['top-marks-nuget-package-manager 0.1.1'],
    );
    assert.deepEqual(
      unchanged.map(({ name }) => name),
      ['top-marks-package-managers', 'top-marks-dart-package-manager'],
    );
  });

  it('puts each extension on its own channel', () => {
    const { publish } = plan([
      container('0.2.0'),
      manager('nuget', '0.2.0'),
      manager('dart', '0.1.0'),
    ]);

    assert.deepEqual(
      publish.map(({ name, preRelease }) => [name, preRelease]),
      [
        ['top-marks-package-managers', false],
        ['top-marks-nuget-package-manager', false],
        ['top-marks-dart-package-manager', true],
      ],
    );
  });

  it('fails a run that would publish nothing new, and lets a test run through', () => {
    const extensions = [container('0.1.0'), manager('nuget', '0.1.0')];
    const published = { [CONTAINER]: ['0.1.0-pre'], [manager('nuget', '').id]: ['0.1.0-pre'] };

    assert.throws(
      () => plan(extensions, published),
      /nothing to publish.*top-marks-package-managers 0\.1\.0 \(pre-release\).*Raise the version/u,
    );
    assert.deepEqual(plan(extensions, published, undefined, false).publish, []);
  });

  describe('the version rule', () => {
    it('refuses a version lower than one already on the Marketplace, naming both', () => {
      assert.throws(
        () =>
          plan([container('0.1.0'), manager('nuget', '0.1.2')], {
            [CONTAINER]: ['0.1.0-pre'],
            [manager('nuget', '').id]: ['0.1.5-pre'],
          }),
        /Nothing was published: top-marks-nuget-package-manager 0\.1\.2 is lower than 0\.1\.5 \(pre-release\), which the Marketplace already has/u,
      );
    });

    it('counts a version on either channel, and compares numbers, not text', () => {
      // A release 0.10.0 is higher than the pre-release being published, 0.9.0, as a number.
      assert.throws(
        () => plan([container('0.9.0')], { [CONTAINER]: ['0.10.0'] }),
        /top-marks-package-managers 0\.9\.0 is lower than 0\.10\.0 \(release\)/u,
      );
      assert.throws(
        () => plan([container('0.2.0')], { [CONTAINER]: ['0.3.0-pre', '0.1.0'] }),
        /0\.2\.0 is lower than 0\.3\.0 \(pre-release\)/u,
      );
    });

    it('names the highest version when there are several, and every extension that is behind', () => {
      assert.throws(
        () =>
          plan([container('0.1.0'), manager('nuget', '0.1.1'), manager('dart', '0.1.1')], {
            [CONTAINER]: ['0.1.0-pre'],
            [manager('nuget', '').id]: ['0.0.9-pre', '0.1.4-pre', '0.1.3-pre'],
            [manager('dart', '').id]: ['0.1.9-pre'],
          }),
        /nuget-package-manager 0\.1\.1 is lower than 0\.1\.4 \(pre-release\).*; top-marks-dart-package-manager 0\.1\.1 is lower than 0\.1\.9/u,
      );
    });

    it('lets through a higher version, and one the Marketplace already has as its highest', () => {
      const published = {
        [CONTAINER]: ['0.2.0', '0.1.0-pre'],
        [manager('nuget', '').id]: ['0.1.0-pre'],
      };

      // Higher than everything published.
      assert.equal(
        plan([container('0.3.0'), manager('nuget', '0.1.1')], published).publish.length,
        2,
      );
      // The highest published, so unchanged rather than behind.
      assert.deepEqual(
        plan([container('0.2.0'), manager('nuget', '0.1.1')], published).marketplace.unchanged.map(
          ({ name }) => name,
        ),
        ['top-marks-package-managers'],
      );
    });

    it('refuses a lower version even when the run publishes nothing else, and in a test run', () => {
      // The container is on the Marketplace, so it is left out; 0.1.2 is behind 0.1.5 and is refused.
      const published = {
        [CONTAINER]: ['0.1.0-pre'],
        [manager('nuget', '').id]: ['0.1.5-pre', '0.1.1-pre'],
      };

      assert.throws(
        () => plan([container('0.1.0'), manager('nuget', '0.1.2')], published),
        /lower/u,
      );
      assert.throws(
        () => plan([container('0.1.0'), manager('nuget', '0.1.2')], published, undefined, false),
        /lower/u,
      );
    });
  });

  describe('the container rule', () => {
    it('lets a released manager out with a release of the container in the same run', () => {
      const { publish } = plan([container('0.2.0'), manager('nuget', '0.2.0')], {
        [CONTAINER]: ['0.1.0-pre'],
      });

      assert.equal(publish.length, 2);
    });

    it('lets a released manager out with a release of the container already on the Marketplace', () => {
      // The container's newest is a pre-release, but an older release is what VS Code can install.
      const { publish } = plan([container('0.3.0'), manager('nuget', '0.2.0')], {
        [CONTAINER]: ['0.3.0-pre', '0.2.0'],
      });

      assert.deepEqual(
        publish.map(({ name }) => name),
        ['top-marks-nuget-package-manager'],
      );
    });

    it('refuses a released manager when the container has only pre-releases, naming each', () => {
      assert.throws(
        () =>
          plan([container('0.1.0'), manager('nuget', '0.2.0'), manager('maven', '0.4.0')], {
            [CONTAINER]: ['0.1.0-pre'],
          }),
        /Nothing was published: top-marks-nuget-package-manager 0\.2\.0 \(release\) is a release and needs a release of TopMarksDevelopment\.top-marks-package-managers.*; top-marks-maven-package-manager 0\.4\.0/u,
      );
      // The container in the run, but as a pre-release, is no better.
      assert.throws(
        () => plan([container('0.3.0'), manager('nuget', '0.2.0')], { [CONTAINER]: ['0.1.0-pre'] }),
        /is a release and needs a release/u,
      );
    });

    it('lets a pre-release manager out beside any container', () => {
      assert.equal(plan([container('0.2.0'), manager('dart', '0.1.0')]).publish.length, 2);
      assert.equal(
        plan([container('0.1.0'), manager('dart', '0.1.0')], { [CONTAINER]: ['0.1.0-pre'] }).publish
          .length,
        1,
      );
    });

    it('refuses a manager whose container is nowhere', () => {
      assert.throws(
        () => plan([manager('dart', '0.1.0')]),
        /needs TopMarksDevelopment\.top-marks-package-managers, which is neither in this run nor on the Marketplace/u,
      );
    });
  });

  describe("the GitHub release's flag", () => {
    it('is a pre-release exactly when everything published is one', () => {
      const allPre = [container('0.1.0'), manager('dart', '0.1.0')];
      const mixed = [container('0.2.0'), manager('nuget', '0.2.0'), manager('dart', '0.1.0')];

      assert.equal(plan(allPre, {}, true).publish.length, 2);
      assert.equal(plan(mixed, {}, false).publish.length, 3);
      assert.throws(
        () => plan(allPre, {}, false),
        /is not marked as a pre-release, but it publishes top-marks-package-managers 0\.1\.0 \(pre-release\)/u,
      );
      assert.throws(() => plan(mixed, {}, true), /is marked as a pre-release.*\(release\)/u);
    });

    it('is judged by what is published, not by what is left out', () => {
      // The container is released already; only a pre-release manager goes out.
      const extensions = [container('0.2.0'), manager('dart', '0.1.0')];
      const published = { [CONTAINER]: ['0.2.0'] };

      assert.equal(plan(extensions, published, true).publish.length, 1);
      assert.throws(() => plan(extensions, published, false), /not marked/u);
    });
  });

  describe('each registry on its own', () => {
    const extensions = [container('0.1.0'), manager('nuget', '0.1.1'), manager('dart', '0.1.0')];
    const everything = {
      [CONTAINER]: ['0.1.0-pre'],
      [manager('nuget', '').id]: ['0.1.1-pre'],
      [manager('dart', '').id]: ['0.1.0-pre'],
    };
    const names = (entries: readonly { name: string }[]) => entries.map(({ name }) => name);

    it('publishes to Open VSX what it lacks, and nothing to a Marketplace that has it all', () => {
      // A run again after Open VSX failed partway: the container and NuGet went out there.
      const result = plan(extensions, everything, true, true, {
        [CONTAINER]: ['0.1.0-pre'],
        [manager('nuget', '').id]: ['0.1.1-pre'],
        [manager('dart', '').id]: ['0.0.9-pre'],
      });

      assert.deepEqual(result.marketplace.publish, []);
      assert.deepEqual(names(result.openVsx.publish), ['top-marks-dart-package-manager']);
      assert.deepEqual(names(result.publish), ['top-marks-dart-package-manager']);
      assert.deepEqual(names(result.openVsx.unchanged), [
        'top-marks-package-managers',
        'top-marks-nuget-package-manager',
      ]);
    });

    it('publishes to the Marketplace what it lacks, and nothing to an Open VSX that has it all', () => {
      const result = plan(extensions, { [CONTAINER]: ['0.1.0-pre'] }, true, true, everything);

      assert.deepEqual(names(result.marketplace.publish), [
        'top-marks-nuget-package-manager',
        'top-marks-dart-package-manager',
      ]);
      assert.deepEqual(result.openVsx.publish, []);
    });

    it('lists each file once, container first, when the registries lack different things', () => {
      const result = plan(
        extensions,
        { [CONTAINER]: ['0.1.0-pre'], [manager('dart', '').id]: ['0.1.0-pre'] },
        true,
        true,
        {
          [CONTAINER]: ['0.0.9-pre'],
          [manager('nuget', '').id]: ['0.1.1-pre'],
          [manager('dart', '').id]: ['0.0.9-pre'],
        },
      );

      assert.deepEqual(names(result.marketplace.publish), ['top-marks-nuget-package-manager']);
      assert.deepEqual(names(result.openVsx.publish), [
        'top-marks-package-managers',
        'top-marks-dart-package-manager',
      ]);
      assert.equal(
        formatPlan(result.publish),
        'pre-release:top-marks-package-managers-0.1.0.vsix ' +
          'pre-release:top-marks-nuget-package-manager-0.1.1.vsix ' +
          'pre-release:top-marks-dart-package-manager-0.1.0.vsix',
      );
    });

    it('refuses to send Open VSX an extension it has no version of, which it cannot trust yet', () => {
      // Open VSX as it is before the owner's first publish by hand: nothing at all.
      assert.throws(
        () => plan(extensions, { [CONTAINER]: ['0.1.0-pre'] }, true, true, {}),
        /^Error: Nothing was published: Open VSX has no version of TopMarksDevelopment\.top-marks-package-managers, TopMarksDevelopment\.top-marks-nuget-package-manager, TopMarksDevelopment\.top-marks-dart-package-manager, so it can have no trusted publisher there.*Publish a version of each once by hand/u,
      );
      // A new manager added to a suite Open VSX already has.
      assert.throws(
        () =>
          plan(extensions, {}, true, true, {
            [CONTAINER]: ['0.0.9-pre'],
            [manager('nuget', '').id]: ['0.0.9-pre'],
          }),
        /Open VSX has no version of TopMarksDevelopment\.top-marks-dart-package-manager, so/u,
      );
      // A test run publishes nothing, so it plans as usual.
      assert.equal(plan(extensions, {}, undefined, false, {}).openVsx.publish.length, 3);
      // Every extension once on Open VSX: a newer version goes out by trusted publishing.
      assert.equal(
        plan(extensions, everything, true, true, {
          [CONTAINER]: ['0.0.1-pre'],
          [manager('nuget', '').id]: ['0.0.1-pre'],
          [manager('dart', '').id]: ['0.0.1-pre'],
        }).openVsx.publish.length,
        3,
      );
    });

    it('fails a run only when neither registry lacks anything, naming both', () => {
      assert.throws(
        () => plan(extensions, everything),
        /nothing to publish: every extension is at a version the Marketplace and Open VSX already have/u,
      );
      assert.equal(
        plan(extensions, everything, true, true, {
          [CONTAINER]: ['0.0.9-pre'],
          [manager('nuget', '').id]: ['0.0.9-pre'],
          [manager('dart', '').id]: ['0.0.9-pre'],
        }).publish.length,
        3,
      );
    });

    it('applies the version rule to each registry with its own versions', () => {
      assert.throws(
        () =>
          plan([container('0.1.0'), manager('nuget', '0.1.2')], {}, undefined, true, {
            [manager('nuget', '').id]: ['0.1.5-pre'],
          }),
        /^Error: Nothing was published: top-marks-nuget-package-manager 0\.1\.2 is lower than 0\.1\.5 \(pre-release\), which Open VSX already has\. /u,
      );
    });

    it('needs a release of the container on the same registry for a released manager', () => {
      // The Marketplace has a released container; Open VSX has only its pre-release.
      const extensions = [container('0.1.0'), manager('nuget', '0.2.0')];

      assert.throws(
        () =>
          plan(extensions, { [CONTAINER]: ['0.2.0', '0.1.0-pre'] }, false, true, {
            [CONTAINER]: ['0.1.0-pre'],
            [manager('nuget', '').id]: ['0.1.0-pre'],
          }),
        /^Error: Nothing was published: top-marks-nuget-package-manager 0\.2\.0 \(release\) is a release and needs a release of TopMarksDevelopment\.top-marks-package-managers, which is not in this run nor on Open VSX\.$/u,
      );
      assert.throws(
        () =>
          plan([manager('dart', '0.1.0')], { [CONTAINER]: ['0.1.0-pre'] }, true, true, {
            [manager('dart', '').id]: ['0.0.9-pre'],
          }),
        /which is neither in this run nor on Open VSX\.$/u,
      );
      // Unchanged on Open VSX, where the container is released: only the Marketplace's rule counts.
      assert.equal(
        plan(extensions, { [CONTAINER]: ['0.2.0', '0.1.0-pre'] }, false, true, {
          [CONTAINER]: ['0.2.0', '0.1.0-pre'],
          [manager('nuget', '').id]: ['0.2.0'],
        }).marketplace.publish.length,
        1,
      );
    });

    it("judges the GitHub release's flag by what either registry publishes", () => {
      // Only Open VSX lacks the released NuGet manager; the release publishes a release.
      const extensions = [container('0.2.0'), manager('nuget', '0.2.0'), manager('dart', '0.1.1')];
      const published = {
        [CONTAINER]: ['0.2.0'],
        [manager('nuget', '').id]: ['0.2.0'],
      };
      const openVsx = {
        [CONTAINER]: ['0.2.0'],
        [manager('nuget', '').id]: ['0.1.0-pre'],
        [manager('dart', '').id]: ['0.1.0-pre'],
      };

      assert.throws(() => plan(extensions, published, true, true, openVsx), /\(release\)/u);
      assert.equal(plan(extensions, published, false, true, openVsx).publish.length, 2);
    });
  });

  it('writes the plan as the publish job reads it, in order', () => {
    const { publish } = plan([
      manager('dart', '0.1.0'),
      container('0.2.0'),
      manager('nuget', '0.2.0'),
    ]);

    assert.equal(
      formatPlan(publish),
      'release:top-marks-package-managers-0.2.0.vsix ' +
        'pre-release:top-marks-dart-package-manager-0.1.0.vsix ' +
        'release:top-marks-nuget-package-manager-0.2.0.vsix',
    );
    // Every entry is one the publish job's check accepts.
    for (const entry of formatPlan(publish).split(' ')) {
      assert.match(entry, /^(?:pre-release|release):[a-z0-9-]+-\d+\.\d+\.\d+\.vsix$/u);
    }
  });

  it('refuses no extensions, a bad version, and a circle of dependencies', () => {
    assert.throws(() => plan([]), /no extension/u);
    assert.throws(() => plan([container('0.1')]), /major\.minor\.patch/u);

    const a = { ...container('0.1.0'), dependencies: [manager('nuget', '').id] };

    assert.throws(() => plan([a, manager('nuget', '0.1.0')]), /in a circle/u);
  });

  it('reads the flags as the workflow passes them, and nothing else', () => {
    assert.equal(parseReleaseFlag('true'), true);
    assert.equal(parseReleaseFlag('false'), false);
    assert.equal(parseReleaseFlag(''), undefined);
    assert.equal(parseReleaseFlag(undefined), undefined);
    assert.throws(() => parseReleaseFlag('yes'), /RELEASE_PRERELEASE.*true, false or empty/u);
    assert.equal(parsePublishFlag('true'), true);
    assert.equal(parsePublishFlag('false'), false);
    assert.equal(parsePublishFlag(''), true);
    assert.throws(() => parsePublishFlag('1'), /PUBLISH.*true, false or empty/u);
  });
});

describe('reading the Marketplace', () => {
  const ids = [CONTAINER, `${PUBLISHER}.top-marks-nuget-package-manager`];

  it('asks for every extension in one query, with their versions and whether each is a pre-release', () => {
    const query = marketplaceQuery(ids);

    assert.deepEqual(
      query.filters[0]?.criteria.map(({ value }) => value),
      ids,
    );
    assert.ok(
      query.filters.every(({ criteria }) => criteria.every(({ filterType }) => filterType === 7)),
    );
    assert.equal(query.filters[0]?.pageSize, 2);
    // IncludeVersions | IncludeVersionProperties, and not IncludeLatestVersionOnly.
    assert.equal(query.flags, 1 | 16);
  });

  it('reads each version and its channel, and an extension it does not list as having none', () => {
    const answer = {
      results: [
        {
          extensions: [
            {
              publisher: { publisherName: 'topmarksdevelopment' },
              extensionName: 'top-marks-package-managers',
              versions: [
                {
                  version: '0.3.0',
                  properties: [
                    { key: 'Microsoft.VisualStudio.Code.Engine', value: '^1.100.0' },
                    { key: 'Microsoft.VisualStudio.Code.PreRelease', value: 'true' },
                  ],
                },
                { version: '0.2.0', properties: [] },
                { version: '0.1.0' },
              ],
            },
            // Not asked for: ignored.
            { publisher: { publisherName: 'other' }, extensionName: 'thing', versions: [] },
          ],
          resultMetadata: [],
        },
      ],
    };
    const found = readMarketplace(ids, answer);

    assert.deepEqual(found.get(CONTAINER.toLowerCase()), [
      { version: '0.3.0', preRelease: true },
      { version: '0.2.0', preRelease: false },
      { version: '0.1.0', preRelease: false },
    ]);
    assert.deepEqual(found.get(ids[1]?.toLowerCase() ?? ''), []);
    assert.equal(found.size, 2);
  });

  it('refuses an answer it cannot read rather than taking it as "nothing published"', () => {
    for (const answer of [
      null,
      {},
      { results: [] },
      { results: [{}] },
      { errorCode: 0, message: 'Something went wrong' },
      { results: [{ extensions: [{ extensionName: 'x' }] }] },
      {
        results: [
          {
            extensions: [
              {
                publisher: { publisherName: PUBLISHER },
                extensionName: 'top-marks-package-managers',
              },
            ],
          },
        ],
      },
      {
        results: [
          {
            extensions: [
              {
                publisher: { publisherName: PUBLISHER },
                extensionName: 'top-marks-package-managers',
                versions: [{}],
              },
            ],
          },
        ],
      },
    ]) {
      assert.throws(
        () => readMarketplace(ids, answer),
        /could not be read/u,
        JSON.stringify(answer),
      );
    }
  });
});

describe('reading Open VSX', () => {
  // As https://open-vsx.org/api/-/query answered on 7 December 2026, cut down to what is read.
  const version = (number: string, preRelease: boolean, targetPlatform = 'universal') => ({
    namespace: PUBLISHER,
    name: 'top-marks-package-managers',
    version: number,
    preRelease,
    targetPlatform,
  });

  it('asks for every version of one extension, a page at a time', () => {
    const url = new URL(openVsxQuery(CONTAINER, 1000));

    assert.equal(url.origin + url.pathname, 'https://open-vsx.org/api/-/query');
    assert.equal(url.searchParams.get('extensionId'), CONTAINER);
    assert.equal(url.searchParams.get('includeAllVersions'), 'true');
    assert.equal(url.searchParams.get('offset'), '1000');
    assert.equal(url.searchParams.get('size'), '1000');
  });

  it('reads each version once, with its channel, whatever its platforms or case', () => {
    const page = readOpenVsx(CONTAINER.toLowerCase(), {
      offset: 0,
      totalSize: 5,
      extensions: [
        version('0.3.0', true),
        version('0.3.0', true, 'linux-x64'),
        version('0.2.0', false),
        // Not asked for: ignored, but counted as received.
        { ...version('9.9.9', false), name: 'other' },
        { ...version('0.1.0', true), namespace: 'topmarksdevelopment' },
      ],
    });

    assert.deepEqual(page, {
      versions: [
        { version: '0.3.0', preRelease: true },
        { version: '0.2.0', preRelease: false },
        { version: '0.1.0', preRelease: true },
      ],
      received: 5,
      total: 5,
    });
    // An extension Open VSX does not have.
    assert.deepEqual(readOpenVsx(CONTAINER, { offset: 0, totalSize: 0, extensions: [] }), {
      versions: [],
      received: 0,
      total: 0,
    });
  });

  it('refuses an answer it cannot read rather than taking it as "nothing published"', () => {
    for (const answer of [
      null,
      {},
      { extensions: [] },
      { totalSize: 0 },
      { error: 'Something went wrong', extensions: [], totalSize: 0 },
      { totalSize: 1, extensions: [{ name: 'top-marks-package-managers' }] },
      { totalSize: 1, extensions: [{ ...version('0.1.0', true), version: undefined }] },
      // A channel that is not said is not read as a release.
      { totalSize: 1, extensions: [{ ...version('0.1.0', true), preRelease: undefined }] },
      { totalSize: 1, extensions: [{ ...version('0.1.0', true), preRelease: 'false' }] },
    ]) {
      assert.throws(
        () => readOpenVsx(CONTAINER, answer),
        /Open VSX's answer could not be read/u,
        JSON.stringify(answer),
      );
    }
  });

  it('needs a namespace named exactly as the publisher, case and all', () => {
    const namespace = { extensions: {}, name: PUBLISHER, verified: false };

    assert.doesNotThrow(() => checkOpenVsxNamespace(PUBLISHER, 200, namespace));
    assert.throws(
      () => checkOpenVsxNamespace(PUBLISHER, 200, { ...namespace, name: 'topmarksdevelopment' }),
      /publisher is TopMarksDevelopment but Open VSX's namespace is topmarksdevelopment/u,
    );
    assert.throws(
      () => checkOpenVsxNamespace(PUBLISHER, 404, { error: `Namespace not found: ${PUBLISHER}` }),
      /Open VSX has no namespace TopMarksDevelopment/u,
    );
    assert.throws(
      () => checkOpenVsxNamespace(PUBLISHER, 500, {}),
      /could not be read \(HTTP 500\)/u,
    );
    assert.throws(() => checkOpenVsxNamespace(PUBLISHER, 200, {}), /could not be read/u);
  });

  it("is what every extension's package.json names as its publisher, exactly", () => {
    // Open VSX's trusted publishing compares the two case-sensitively (eclipse-openvsx/openvsx#2279).
    const folders = readdirSync(path.join(ROOT, 'extensions'));

    assert.equal(folders.length, 9);
    for (const folder of folders) {
      const manifest = JSON.parse(
        readFileSync(path.join(ROOT, 'extensions', folder, 'package.json'), 'utf8'),
      ) as { publisher?: unknown };

      assert.equal(manifest.publisher, PUBLISHER, folder);
    }
  });
});

describe('asking the registries', () => {
  type Call = { url: string; init: RequestInit };

  /** A stand-in `fetch` that answers from `route` and writes down each request. */
  function fakeFetch(route: (url: URL, init: RequestInit) => Response | Promise<Response>) {
    const calls: Call[] = [];
    const fetchImpl = async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return route(new URL(url), init);
    };

    return { calls, fetchImpl };
  }

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  const entry = (version: string, preRelease: boolean, targetPlatform = 'universal') => ({
    namespace: PUBLISHER,
    name: 'top-marks-package-managers',
    version,
    preRelease,
    targetPlatform,
  });

  describe('Open VSX', () => {
    it('reads every page, however short, and each version once, with a time limit on each', async () => {
      // Three entries in all, the first page holding two: a short page that is not the last.
      const { calls, fetchImpl } = fakeFetch((url) =>
        url.searchParams.get('offset') === '0'
          ? json({
              offset: 0,
              totalSize: 3,
              extensions: [entry('0.3.0', true), entry('0.2.0', false)],
            })
          : json({ offset: 2, totalSize: 3, extensions: [entry('0.3.0', true, 'linux-x64')] }),
      );
      const found = await askOpenVsx([CONTAINER], fetchImpl);

      assert.deepEqual(found.get(CONTAINER.toLowerCase()), [
        { version: '0.3.0', preRelease: true },
        { version: '0.2.0', preRelease: false },
      ]);
      assert.deepEqual(
        calls.map(({ url }) => new URL(url).searchParams.get('offset')),
        ['0', '2'],
      );
      for (const { init } of calls) {
        assert.ok(init.signal instanceof AbortSignal);
      }
    });

    it('asks for each extension, and takes one it does not have as having none', async () => {
      const { calls, fetchImpl } = fakeFetch(() =>
        json({ offset: 0, totalSize: 0, extensions: [] }),
      );
      const ids = [CONTAINER, `${PUBLISHER}.top-marks-nuget-package-manager`];
      const found = await askOpenVsx(ids, fetchImpl);

      assert.deepEqual(
        [...found],
        [
          [ids[0]?.toLowerCase(), []],
          [ids[1]?.toLowerCase(), []],
        ],
      );
      assert.deepEqual(
        calls.map(({ url }) => new URL(url).searchParams.get('extensionId')),
        ids,
      );
    });

    it('stops, and publishes nothing, when it cannot read every version', async () => {
      const cases: [string, () => Response | Promise<Response>, RegExp][] = [
        [
          'a page that lists more than it gives',
          () => json({ offset: 0, totalSize: 5, extensions: [] }),
          /^Error: Open VSX's answer could not be read \(it lists 5 entries of TopMarksDevelopment\.top-marks-package-managers but gave none after 0\), so nothing was published\.$/u,
        ],
        [
          'a server error',
          () => json({ error: 'Internal error' }, 503),
          /^Error: Open VSX answered HTTP 503, so nothing was published\.$/u,
        ],
        [
          'an answer that is not JSON',
          () => new Response('<html>busy</html>', { status: 200 }),
          /^Error: Open VSX answered HTTP 200, not with JSON, so nothing was published\.$/u,
        ],
        [
          'a request that timed out',
          () => {
            throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
          },
          /^Error: Open VSX could not be reached \(The operation was aborted due to timeout\), so nothing was published\.$/u,
        ],
        [
          'an error it answered with',
          () => json({ error: 'Something went wrong' }),
          /^Error: Open VSX's answer could not be read \(it answered with an error: Something went wrong\)/u,
        ],
      ];

      for (const [name, route, message] of cases) {
        const { fetchImpl } = fakeFetch(route);

        await assert.rejects(askOpenVsx([CONTAINER], fetchImpl), message, name);
      }
    });
  });

  describe('the script', () => {
    const NUGET = `${PUBLISHER}.top-marks-nuget-package-manager`;
    const manifests = [
      {
        publisher: PUBLISHER,
        name: 'top-marks-package-managers',
        version: '0.1.0',
        dependencies: [],
      },
      {
        publisher: PUBLISHER,
        name: 'top-marks-nuget-package-manager',
        version: '0.1.1',
        dependencies: [CONTAINER],
      },
    ];

    /**
     * The registries as `run` is given them: the Marketplace has the container 0.1.0 and NuGet
     * 0.1.0, and Open VSX what `openVsx` says, by ID; its namespace answers `namespace`.
     */
    function registries(
      openVsx: Record<string, readonly string[]>,
      namespace: () => Response = () => json({ name: PUBLISHER, extensions: {}, verified: false }),
    ) {
      return fakeFetch((url, init) => {
        if (url.hostname === 'marketplace.visualstudio.com') {
          assert.equal(init.method, 'POST');
          return json({
            results: [
              {
                extensions: [CONTAINER, NUGET].map((id) => ({
                  publisher: { publisherName: PUBLISHER },
                  extensionName: id.slice(PUBLISHER.length + 1),
                  versions: [
                    {
                      version: '0.1.0',
                      properties: [
                        { key: 'Microsoft.VisualStudio.Code.PreRelease', value: 'true' },
                      ],
                    },
                  ],
                })),
              },
            ],
          });
        }

        assert.equal(url.hostname, 'open-vsx.org');

        if (url.pathname === '/api/-/query') {
          const id = url.searchParams.get('extensionId') ?? '';
          const versions = openVsx[id] ?? [];

          return json({
            offset: 0,
            totalSize: versions.length,
            extensions: versions.map((version) => ({
              namespace: PUBLISHER,
              name: id.slice(PUBLISHER.length + 1),
              version,
              preRelease: true,
              targetPlatform: 'universal',
            })),
          });
        }

        assert.equal(url.pathname, `/api/${PUBLISHER}`);
        return namespace();
      });
    }

    async function run(fetchImpl: ReturnType<typeof registries>['fetchImpl']) {
      const folder = mkdtempSync(path.join(os.tmpdir(), 'release-plan-'));
      const output = path.join(folder, 'output.txt');
      const lines: string[] = [];

      try {
        await main({
          env: { PUBLISH: 'true', RELEASE_PRERELEASE: 'true', GITHUB_OUTPUT: output },
          fetch: fetchImpl,
          manifests,
          log: (line) => lines.push(line),
        });

        return { output: readFileSync(output, 'utf8'), lines };
      } finally {
        rmSync(folder, { recursive: true, force: true });
      }
    }

    it("writes each registry's plan and the plan of both, after checking the namespace", async () => {
      const { calls, fetchImpl } = registries({ [CONTAINER]: ['0.0.9'], [NUGET]: ['0.1.0'] });
      const { output, lines } = await run(fetchImpl);

      assert.equal(
        output,
        'marketplace=pre-release:top-marks-nuget-package-manager-0.1.1.vsix\n' +
          'openvsx=pre-release:top-marks-package-managers-0.1.0.vsix ' +
          'pre-release:top-marks-nuget-package-manager-0.1.1.vsix\n' +
          'publish=pre-release:top-marks-package-managers-0.1.0.vsix ' +
          'pre-release:top-marks-nuget-package-manager-0.1.1.vsix\n',
      );
      assert.ok(
        lines.includes(
          'Publishing top-marks-nuget-package-manager 0.1.1 to the Marketplace as a pre-release.',
        ),
      );
      assert.ok(
        lines.includes(
          'Leaving out top-marks-package-managers 0.1.0: the Marketplace already has it.',
        ),
      );
      assert.equal(
        calls.filter(({ url }) => url === `https://open-vsx.org/api/${PUBLISHER}`).length,
        1,
      );
    });

    it('asks for no namespace when nothing goes to Open VSX', async () => {
      const { calls, fetchImpl } = registries(
        { [CONTAINER]: ['0.1.0'], [NUGET]: ['0.1.1'] },
        () => {
          throw new Error('The namespace was asked for.');
        },
      );
      const { output } = await run(fetchImpl);

      assert.match(output, /^openvsx=$/mu);
      assert.equal(calls.filter(({ url }) => url.endsWith(`/api/${PUBLISHER}`)).length, 0);
    });

    it('stops, writing no plan, when the namespace is missing or another case', async () => {
      const ahead = { [CONTAINER]: ['0.0.9'], [NUGET]: ['0.1.0'] };

      for (const [namespace, message] of [
        [
          () => json({ error: `Namespace not found: ${PUBLISHER}` }, 404),
          /no namespace TopMarksDevelopment/u,
        ],
        [
          () => json({ name: 'topmarksdevelopment', extensions: {} }),
          /Open VSX's namespace is topmarksdevelopment/u,
        ],
      ] as const) {
        await assert.rejects(run(registries(ahead, namespace).fetchImpl), (error: Error) => {
          assert.match(error.message, message);
          return true;
        });
      }
    });
  });
});
