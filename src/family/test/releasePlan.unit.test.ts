import assert from 'node:assert/strict';

import {
  formatPlan,
  isPreRelease,
  marketplaceQuery,
  parsePublishFlag,
  parseReleaseFlag,
  readMarketplace,
  releasePlan,
  type Extension,
  type MarketplaceVersion,
} from '../../../scripts/release-plan.mjs';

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

/** The Marketplace's versions by ID, as `readMarketplace` keys them; `-pre` marks a pre-release. */
function marketplace(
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

function plan(
  extensions: readonly Extension[],
  published: Record<string, readonly string[]> = {},
  releasePrerelease?: boolean,
  publishing = true,
) {
  return releasePlan({
    extensions,
    marketplace: marketplace(published),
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
    const { publish, unchanged } = plan([manager('nuget', '0.1.0'), container('0.1.0')]);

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
    const { publish, unchanged } = plan(
      [container('0.1.0'), manager('nuget', '0.1.1'), manager('dart', '0.1.0')],
      {
        [CONTAINER]: ['0.1.0-pre'],
        [manager('nuget', '').id]: ['0.1.0-pre'],
        [manager('dart', '').id]: ['0.1.0-pre'],
      },
    );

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
        plan([container('0.2.0'), manager('nuget', '0.1.1')], published).unchanged.map(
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
