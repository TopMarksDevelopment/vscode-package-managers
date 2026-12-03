import assert from 'node:assert/strict';

import type { PackageVersionMetadata } from '../extension/feeds/packageFeed';
import type { AggregatedPackage } from '../extension/feeds/packageFeedService';
import type { AcceptedLicenses } from '../extension/packages/licenseAcceptance';
import {
  checkLicenses,
  licensePrompt,
  readAcceptedLicenses,
  rememberLicenses,
} from '../extension/packages/licenseAcceptance';
import { parseVersion } from '../extension/packages/nugetVersion';

function feedPackage(
  version: string,
  metadata: Partial<PackageVersionMetadata> | undefined,
  errors: string[] = [],
): AggregatedPackage {
  const parsed = parseVersion(version);
  assert.ok(parsed);
  return {
    errors,
    found: true,
    versions: [
      {
        feedKey: 'https://api.nuget.org/v3/index.json',
        feedName: 'nuget.org',
        listed: true,
        parsed,
        reportsAdvisories: true,
        version,
        ...(metadata
          ? {
              metadata: {
                dependencyGroups: [],
                id: 'Contoso.Sdk',
                requireLicenseAcceptance: false,
                tags: [],
                version,
                vulnerabilities: [],
                ...metadata,
              },
            }
          : {}),
      },
    ],
  };
}

describe('license acceptance', () => {
  it('asks only about versions that require acceptance', async () => {
    const packages: Record<string, AggregatedPackage> = {
      'contoso.sdk': feedPackage('2.0.0', {
        licenseExpression: 'LicenseRef-Contoso',
        requireLicenseAcceptance: true,
      }),
      serilog: feedPackage('4.2.0', { licenseExpression: 'Apache-2.0' }),
    };
    const checks = await checkLicenses(
      [
        { id: 'Contoso.Sdk', version: '2.0.0' },
        { id: 'Serilog', version: '4.2.0' },
      ],
      (id) => Promise.resolve(packages[id.toLowerCase()] as AggregatedPackage),
    );

    assert.deepEqual(licensePrompt(checks, {}), {
      confirmLabel: 'Accept',
      detail:
        'Contoso.Sdk 2.0.0: LicenseRef-Contoso\n\nBy continuing you accept these license terms.',
      message: 'This package requires license acceptance.',
    });
    assert.equal(licensePrompt([checks[1] as (typeof checks)[number]], {}), undefined);
  });

  it('asks rather than proceeding when a license cannot be checked', async () => {
    const checks = await checkLicenses(
      [
        { id: 'Offline.Package', version: '1.0.0' },
        { id: 'Unlisted.Version', version: '9.9.9' },
        { id: 'No.Metadata', version: '1.0.0' },
      ],
      (id) =>
        id === 'Offline.Package'
          ? Promise.reject(new Error('Private: authentication is required'))
          : Promise.resolve(
              id === 'No.Metadata' ? feedPackage('1.0.0', undefined) : feedPackage('1.0.0', {}),
            ),
    );

    assert.deepEqual(licensePrompt(checks, {}), {
      confirmLabel: 'Continue',
      detail: [
        'Offline.Package 1.0.0: the license could not be checked (Private: authentication is required)',
        'Unlisted.Version 9.9.9: the license could not be checked (9.9.9 was not found on any enabled package source)',
        'No.Metadata 1.0.0: the license could not be checked (1.0.0 was not found on any enabled package source)',
        '',
        'Continue only if you have reviewed the licenses that could not be checked.',
      ].join('\n'),
      message: 'Some package licenses could not be checked.',
    });
  });

  describe('remembering accepted terms', () => {
    async function check(version: string, metadata: Partial<PackageVersionMetadata>) {
      return checkLicenses([{ id: 'Contoso.Sdk', version }], () =>
        Promise.resolve(feedPackage(version, { requireLicenseAcceptance: true, ...metadata })),
      );
    }

    it('does not ask again until a license expression or URL changes', async () => {
      const first = await check('1.0.0', { licenseExpression: 'MIT' });
      const accepted = rememberLicenses({}, first);

      assert.equal(
        licensePrompt(await check('2.0.0', { licenseExpression: 'MIT' }), accepted),
        undefined,
      );
      assert.deepEqual(
        licensePrompt(await check('3.0.0', { licenseExpression: 'LicenseRef-Contoso' }), accepted),
        {
          confirmLabel: 'Accept',
          detail:
            'Contoso.Sdk 3.0.0: LicenseRef-Contoso (changed from MIT, accepted for 1.0.0)\n\n' +
            'By continuing you accept these license terms.',
          message: 'A package license has changed since you accepted it.',
        },
      );

      const eula = 'https://contoso.example.test/eula';
      const byUrl = rememberLicenses({}, await check('1.0.0', { licenseUrl: eula }));
      assert.equal(licensePrompt(await check('1.1.0', { licenseUrl: eula }), byUrl), undefined);
    });

    it('accepts an embedded license file for its own version only', async () => {
      const fileLicense = {
        licenseUrl: 'https://www.nuget.org/packages/Contoso.Sdk/1.0.0/license',
      };
      const accepted = rememberLicenses({}, await check('1.0.0', fileLicense));

      assert.equal(licensePrompt(await check('1.0.0', fileLicense), accepted), undefined);
      assert.match(
        licensePrompt(await check('1.1.0', { licenseFile: 'LICENSE.txt' }), accepted)?.detail ?? '',
        /Contoso\.Sdk 1\.1\.0: the license file in the package \(you accepted the file in 1\.0\.0; files cannot be compared between versions\)/u,
      );
    });

    it('ignores malformed stored acceptances', () => {
      const stored: AcceptedLicenses = readAcceptedLicenses({
        'contoso.sdk': { terms: { expression: 'MIT', kind: 'expression' }, version: '1.0.0' },
        'broken.terms': { terms: { kind: 'expression' }, version: '1.0.0' },
        'no.version': { terms: { kind: 'file' } },
        'not.an.object': 'MIT',
      });

      assert.deepEqual(Object.keys(stored), ['contoso.sdk']);
      assert.deepEqual(readAcceptedLicenses('corrupt'), {});
    });
  });
});
