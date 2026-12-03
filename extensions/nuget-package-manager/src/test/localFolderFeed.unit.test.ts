import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { toImageDataUri } from '../extension/feeds/iconService';
import { LocalFolderFeed, parseFlatPackageFileName } from '../extension/feeds/localFolderFeed';
import { readZipEntry, withRandomAccessFile } from '../extension/feeds/zipReader';
import { createZip, nuspec, PNG_BYTES } from './support/zipWriter';

describe('LocalFolderFeed', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(tmpdir(), 'top-marks-local-feed-'));

    // Hierarchical layout, as written by `dotnet nuget push` to a folder.
    for (const version of ['1.0.0', '2.0.0-beta.1']) {
      const directory = path.join(root, 'contoso.logging', version);
      await mkdir(directory, { recursive: true });
      await writeFile(
        path.join(directory, 'contoso.logging.nuspec'),
        nuspec(
          'Contoso.Logging',
          version,
          `<license type="expression">MIT</license>
    <dependencies>
      <group targetFramework="net8.0">
        <dependency id="Contoso.Core" version="[1.0.0, )" />
      </group>
    </dependencies>`,
        ),
      );
    }

    // Flat layout with a compressed manifest and an embedded icon.
    await writeFile(
      path.join(root, 'Contoso.Icons.3.1.0.nupkg'),
      createZip([
        {
          compress: true,
          data: nuspec(
            'Contoso.Icons',
            '3.1.0',
            '<icon>images\\icon.png</icon><license type="file">LICENSE.txt</license>',
          ),
          name: 'Contoso.Icons.nuspec',
        },
        { data: PNG_BYTES, name: 'images/icon.png' },
      ]),
    );
    await writeFile(path.join(root, 'Contoso.Icons.3.1.0.symbols.nupkg'), 'ignored');
    await mkdir(path.join(root, 'not-a-package', 'also-not-a-version'), { recursive: true });
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it('searches both layouts, honouring the prerelease setting', async () => {
    const feed = new LocalFolderFeed('local', 'Local', root);

    const stable = await feed.search('contoso', { includePrerelease: false, skip: 0, take: 10 });
    const prerelease = await feed.search('LOGGING', { includePrerelease: true, skip: 0, take: 10 });

    assert.deepEqual(
      stable.results.map((result) => [result.id, result.version, result.description]),
      [
        ['Contoso.Icons', '3.1.0', 'Contoso.Icons description'],
        ['Contoso.Logging', '1.0.0', 'Contoso.Logging description'],
      ],
    );
    assert.deepEqual(
      prerelease.results.map((result) => [result.id, result.version]),
      [['Contoso.Logging', '2.0.0-beta.1']],
    );
    assert.equal(stable.totalHits, 2);
  });

  it('pages search results', async () => {
    const feed = new LocalFolderFeed('local', 'Local', root);
    const page = await feed.search('', { includePrerelease: false, skip: 1, take: 1 });

    assert.deepEqual(
      page.results.map((result) => result.id),
      ['Contoso.Logging'],
    );
    assert.equal(page.totalHits, 2);
  });

  it('reads versions with manifest metadata and no advisory data', async () => {
    const feed = new LocalFolderFeed('local', 'Local', root);
    const versions = await feed.getVersions('CONTOSO.LOGGING');

    assert.equal(feed.reportsAdvisories, false);
    assert.deepEqual(
      versions?.map((version) => [
        version.version,
        version.listed,
        version.metadata?.licenseExpression,
      ]),
      [
        ['1.0.0', true, 'MIT'],
        ['2.0.0-beta.1', true, 'MIT'],
      ],
    );
    assert.deepEqual(versions?.[0]?.metadata?.dependencyGroups, [
      { dependencies: [{ id: 'Contoso.Core', range: '[1.0.0, )' }], targetFramework: 'net8.0' },
    ]);
    assert.equal(await feed.getVersions('Missing'), undefined);
  });

  it('loads an icon embedded in a flat package and names its license file', async () => {
    const feed = new LocalFolderFeed('local', 'Local', root);
    const [version] = (await feed.getVersions('Contoso.Icons')) ?? [];
    const iconSource = version?.metadata?.iconSource;
    assert.ok(iconSource);
    assert.equal(version?.metadata?.licenseFile, 'LICENSE.txt');

    const bytes = await iconSource.load();
    assert.ok(bytes);
    assert.equal(toImageDataUri(bytes), toImageDataUri(PNG_BYTES));
  });

  it('treats a missing folder as an empty source', async () => {
    const feed = new LocalFolderFeed('local', 'Local', path.join(root, 'missing'));
    assert.deepEqual(
      (await feed.search('', { includePrerelease: true, skip: 0, take: 10 })).results,
      [],
    );
  });
});

describe('parseFlatPackageFileName', () => {
  it('splits at the first dot followed by a valid version', () => {
    assert.deepEqual(parseFlatPackageFileName('Contoso.Data.2.1.0-rc.1.nupkg'), {
      id: 'Contoso.Data',
      version: '2.1.0-rc.1',
    });
    assert.equal(parseFlatPackageFileName('Contoso.Data.symbols.nupkg'), undefined);
    assert.equal(parseFlatPackageFileName('Contoso.1.0.0.symbols.nupkg'), undefined);
    assert.equal(parseFlatPackageFileName('readme.txt'), undefined);
  });
});

describe('readZipEntry', () => {
  it('refuses entries larger than the limit', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'top-marks-zip-'));
    const archive = path.join(directory, 'large.nupkg');

    try {
      await writeFile(
        archive,
        createZip([{ compress: true, data: 'x'.repeat(10_000), name: 'big.nuspec' }]),
      );
      const result = await withRandomAccessFile(archive, (file) =>
        readZipEntry(file, (name) => name === 'big.nuspec', 1000),
      );
      assert.equal(result, undefined);
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  });
});
