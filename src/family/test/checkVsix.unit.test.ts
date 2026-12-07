import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { crc32, deflateRawSync } from 'node:zlib';

import {
  checkVsixFiles,
  parsePlan,
  readVsix,
  readVsixManifest,
  readZipEntries,
} from '../../../scripts/check-vsix.mjs';

const PUBLISHER = 'TopMarksDevelopment';
const CONTAINER = { publisher: PUBLISHER, name: 'top-marks-package-managers', version: '0.1.0' };
const NUGET = { publisher: PUBLISHER, name: 'top-marks-nuget-package-manager', version: '0.2.0' };
const EXTENSIONS = [CONTAINER, NUGET];

interface ZipEntry {
  name: string;
  data: string | Buffer;
  deflate?: boolean;
  flags?: number;
  localName?: string;
  crc?: number;
}

/** A ZIP archive as a VSIX is one: local entries, a central directory and its end. */
function zip(entries: readonly ZipEntry[], { trailing = Buffer.alloc(0) } = {}): Buffer {
  const locals: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const content = Buffer.from(entry.data);
    const stored = entry.deflate ? deflateRawSync(content) : content;
    const name = Buffer.from(entry.name);
    const localName = Buffer.from(entry.localName ?? entry.name);
    const crc = entry.crc ?? crc32(content);
    const local = Buffer.alloc(30);

    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(entry.flags ?? 0, 6);
    local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(localName.length, 26);

    const central = Buffer.alloc(46);

    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(entry.flags ?? 0, 8);
    central.writeUInt16LE(entry.deflate ? 8 : 0, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(content.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);

    locals.push(local, localName, stored);
    directory.push(central, name);
    offset += local.length + localName.length + stored.length;
  }

  const centralDirectory = Buffer.concat(directory);
  const end = Buffer.alloc(22);

  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralDirectory.length, 12);
  end.writeUInt32LE(offset, 16);

  return Buffer.concat([...locals, centralDirectory, end, trailing]);
}

/** The manifest as vsce 4.1.0 writes it, cut down to what is read. */
function vsixManifest({
  publisher = PUBLISHER,
  id,
  version,
  preRelease,
  identity,
  extra = '',
}: {
  publisher?: string;
  id: string;
  version: string;
  preRelease: boolean;
  identity?: string;
  extra?: string;
}): string {
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '\t<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">',
    '\t\t<Metadata>',
    identity ??
      `\t\t\t<Identity Language="en-US" Id="${id}" Version="${version}" Publisher="${publisher}" />`,
    '\t\t\t<Description xml:space="preserve">A parent POM&apos;s versions</Description>',
    '\t\t\t<Properties>',
    '\t\t\t\t<Property Id="Microsoft.VisualStudio.Code.Engine" Value="^1.116.0" />',
    preRelease
      ? '\t\t\t\t<Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="true" />'
      : '',
    extra,
    '\t\t\t</Properties>',
    '\t\t</Metadata>',
    '\t</PackageManifest>',
  ].join('\n');
}

interface Vsix {
  publisher?: string;
  name: string;
  version: string;
  preRelease?: boolean;
  manifest?: Partial<Parameters<typeof vsixManifest>[0]>;
  packageJson?: Record<string, unknown>;
}

/** A VSIX of one extension; anything given in `manifest` or `packageJson` replaces what it holds. */
function vsix({ publisher = PUBLISHER, name, version, preRelease, manifest, packageJson }: Vsix) {
  const pre = preRelease ?? Number(version.split('.')[1]) % 2 === 1;

  return zip([
    {
      name: 'extension.vsixmanifest',
      data: vsixManifest({ publisher, id: name, version, preRelease: pre, ...manifest }),
    },
    { name: '[Content_Types].xml', data: '<Types />' },
    {
      name: 'extension/package.json',
      data: JSON.stringify({ publisher, name, version, ...packageJson }),
      deflate: true,
    },
    { name: 'extension/readme.md', data: '# Readme', deflate: true },
  ]);
}

const containerFile = 'top-marks-package-managers-0.1.0.vsix';
const nugetFile = 'top-marks-nuget-package-manager-0.2.0.vsix';
const goodPlan = `pre-release:${containerFile} release:${nugetFile}`;

function files(overrides: Record<string, Buffer | undefined> = {}): Map<string, Buffer> {
  const all: Record<string, Buffer | undefined> = {
    [containerFile]: vsix(CONTAINER),
    [nugetFile]: vsix(NUGET),
    ...overrides,
  };

  return new Map(
    Object.entries(all).filter((entry): entry is [string, Buffer] => entry[1] !== undefined),
  );
}

function check(
  plan: string,
  given = files(),
  registries: Record<string, string> = { 'The Marketplace': plan, 'Open VSX': plan },
) {
  return checkVsixFiles({ plan, registries, extensions: EXTENSIONS, files: given });
}

describe('check-vsix', () => {
  describe('the plan', () => {
    it('passes when every entry and every file is what the commit makes', () => {
      assert.deepEqual(check(goodPlan), []);
      // A file the build made that this run leaves out is still checked, and may be there.
      assert.deepEqual(check(`release:${nugetFile}`), []);
    });

    it('refuses an entry of any other shape, including a version with a leading zero', () => {
      for (const word of [
        `pre-release:dist/${containerFile}`,
        `pre-release:../${containerFile}`,
        `Release:${nugetFile}`,
        `release:release:${nugetFile}`,
        `--pre-release`,
        `release:top-marks-nuget-package-manager-0.02.0.vsix`,
        `release:top-marks-nuget-package-manager-0.2.0.zip`,
        `release:*.vsix`,
        `release:$(id).vsix`,
      ]) {
        const { entries, problems } = parsePlan(word);

        assert.deepEqual(entries, [], word);
        assert.equal(problems.length, 1, word);
      }
    });

    it('refuses an empty plan and an entry named twice', () => {
      assert.deepEqual(parsePlan('  ').problems, ['The build did not decide what to publish.']);
      assert.deepEqual(parsePlan(`release:${nugetFile} release:${nugetFile}`).problems, [
        `The plan names ${nugetFile} twice.`,
      ]);
    });

    it('reports every bad entry at once, so a bad second entry stops the first being published', () => {
      const problems = check(
        `release:${nugetFile} release:${containerFile} release:top-marks-other-0.2.0.vsix`,
      );

      assert.deepEqual(problems, [
        `The plan publishes ${containerFile} as a release, which its version is not.`,
        'The plan names top-marks-other-0.2.0.vsix, which no extension of this commit packages to.',
      ]);
    });

    it('refuses an entry for a file the build did not make', () => {
      assert.deepEqual(check(goodPlan, files({ [nugetFile]: undefined })), [
        `The plan names ${nugetFile}, which the build did not make.`,
      ]);
    });

    it("takes each registry's plan only from the plan's own entries, and lets one be empty", () => {
      // A run again after Open VSX failed: the Marketplace has everything already.
      assert.deepEqual(
        check(goodPlan, files(), { 'The Marketplace': '', 'Open VSX': goodPlan }),
        [],
      );
      assert.deepEqual(
        check(goodPlan, files(), {
          'The Marketplace': `release:${nugetFile}`,
          'Open VSX': `pre-release:${containerFile}`,
        }),
        [],
      );
      assert.deepEqual(
        check(goodPlan, files(), {
          // The right file on the wrong channel is not the plan's entry.
          'The Marketplace': `pre-release:${nugetFile}`,
          'Open VSX': `${goodPlan} release:top-marks-go-package-manager-0.2.0.vsix ../x`,
        }),
        [
          'Open VSX: The plan holds "../x", which is not an entry.',
          `The Marketplace's plan holds ${nugetFile}, which the plan does not, as it is.`,
          "Open VSX's plan holds top-marks-go-package-manager-0.2.0.vsix, which the plan does not, as it is.",
        ],
      );
    });

    it('refuses an entry that no registry publishes, which the release would list', () => {
      assert.deepEqual(
        check(goodPlan, files(), { 'The Marketplace': `release:${nugetFile}`, 'Open VSX': '' }),
        [`The plan holds ${containerFile}, which no registry's plan publishes.`],
      );
      assert.deepEqual(parsePlan('', true).problems, []);
    });

    it('refuses a file in dist/ that this commit does not package', () => {
      assert.deepEqual(
        check(goodPlan, files({ 'top-marks-nuget-package-manager-0.1.0.vsix': vsix(NUGET) })),
        ['top-marks-nuget-package-manager-0.1.0.vsix is not a file this commit packages.'],
      );
    });
  });

  describe('what is inside each file', () => {
    const cases: [string, Buffer, string, unknown][] = [
      [
        'another publisher in package.json, which is whose credential vsce asks for',
        vsix({ ...NUGET, packageJson: { publisher: 'SomeoneElse' } }),
        'package.json publisher "SomeoneElse"',
        PUBLISHER,
      ],
      [
        'another extension of the same publisher',
        vsix({ ...NUGET, packageJson: { name: 'top-marks-go-package-manager' } }),
        'package.json name "top-marks-go-package-manager"',
        NUGET.name,
      ],
      [
        'another version in package.json',
        vsix({ ...NUGET, packageJson: { version: '0.4.0' } }),
        'package.json version "0.4.0"',
        NUGET.version,
      ],
      [
        'another publisher in the manifest, which the Marketplace reads',
        vsix({ ...NUGET, manifest: { publisher: 'SomeoneElse' } }),
        'manifest Publisher "SomeoneElse"',
        PUBLISHER,
      ],
      [
        'another extension in the manifest',
        vsix({ ...NUGET, manifest: { id: 'top-marks-go-package-manager' } }),
        'manifest Id "top-marks-go-package-manager"',
        NUGET.name,
      ],
      [
        'another version in the manifest',
        vsix({ ...NUGET, manifest: { version: '0.4.0' } }),
        'manifest Version "0.4.0"',
        NUGET.version,
      ],
      [
        'a release packaged as a pre-release',
        vsix({ ...NUGET, preRelease: true }),
        'manifest pre-release flag true',
        false,
      ],
    ];

    for (const [what, archive, difference, wanted] of cases) {
      it(`refuses ${what}`, () => {
        assert.deepEqual(check(goodPlan, files({ [nugetFile]: archive })), [
          `${nugetFile} has ${difference}, where this commit has ${JSON.stringify(wanted)}.`,
        ]);
      });
    }

    it('refuses a pre-release packaged as a release, which vsce would refuse partway through', () => {
      assert.deepEqual(
        check(goodPlan, files({ [containerFile]: vsix({ ...CONTAINER, preRelease: false }) })),
        [`${containerFile} has manifest pre-release flag false, where this commit has true.`],
      );
    });

    it('checks the files the plan leaves out as well', () => {
      assert.equal(
        check(
          `release:${nugetFile}`,
          files({ [containerFile]: vsix({ ...CONTAINER, publisher: 'SomeoneElse' }) }),
        ).length,
        2,
      );
    });

    it('reads what vsce packaged', () => {
      const read = readVsix(vsix(CONTAINER));

      assert.deepEqual(read, {
        packageJson: { publisher: PUBLISHER, name: CONTAINER.name, version: '0.1.0' },
        vsixManifest: {
          publisher: PUBLISHER,
          id: CONTAINER.name,
          version: '0.1.0',
          preRelease: true,
        },
      });
    });
  });

  describe('the archive', () => {
    const manifest = vsixManifest({ id: NUGET.name, version: '0.2.0', preRelease: false });
    const packageJson = JSON.stringify(NUGET);
    const refused: [string, Buffer][] = [
      [
        'two manifests whose names differ only in case, as vsce keeps the last',
        zip([
          { name: 'extension.vsixmanifest', data: manifest },
          { name: 'extension/package.json', data: packageJson },
          { name: 'Extension.vsixmanifest', data: manifest },
        ]),
      ],
      [
        'two entries of one name that it does not read',
        zip([
          { name: 'extension.vsixmanifest', data: manifest },
          { name: 'extension/package.json', data: packageJson },
          { name: 'extension/readme.md', data: 'a' },
          { name: 'extension/readme.md', data: 'b' },
        ]),
      ],
      [
        'a name with a backslash',
        zip([
          { name: 'extension.vsixmanifest', data: manifest },
          { name: 'extension\\package.json', data: packageJson },
        ]),
      ],
      [
        'an encrypted manifest',
        zip([
          { name: 'extension.vsixmanifest', data: manifest, flags: 1 },
          { name: 'extension/package.json', data: packageJson },
        ]),
      ],
      [
        'a local header naming another file',
        zip([
          { name: 'extension.vsixmanifest', data: manifest, localName: 'extension.vsixmanifesx' },
          { name: 'extension/package.json', data: packageJson },
        ]),
      ],
      [
        'a CRC that does not match',
        zip([
          { name: 'extension.vsixmanifest', data: manifest, crc: 1 },
          { name: 'extension/package.json', data: packageJson },
        ]),
      ],
      [
        'anything after the end of its directory',
        zip(
          [
            { name: 'extension.vsixmanifest', data: manifest },
            { name: 'extension/package.json', data: packageJson },
          ],
          { trailing: Buffer.from('more') },
        ),
      ],
      ['no manifest', zip([{ name: 'extension/package.json', data: packageJson }])],
      ['no package.json', zip([{ name: 'extension.vsixmanifest', data: manifest }])],
      ['nothing that is a ZIP archive', Buffer.from('not a zip')],
    ];

    for (const [what, archive] of refused) {
      it(`refuses ${what}`, () => {
        assert.throws(() => readVsix(archive));
        assert.match(
          check(goodPlan, files({ [nugetFile]: archive }))[0] ?? '',
          /could not be read/u,
        );
      });
    }

    it('refuses ZIP64 and an archive that spans disks', () => {
      const plain = zip([{ name: 'extension.vsixmanifest', data: manifest }]);
      const zip64 = Buffer.from(plain);
      const disks = Buffer.from(plain);

      zip64.writeUInt32LE(0xffffffff, zip64.length - 6);
      disks.writeUInt16LE(1, disks.length - 18);

      assert.throws(() => readZipEntries(zip64, ['extension.vsixmanifest']), /ZIP64/u);
      assert.throws(() => readZipEntries(disks, ['extension.vsixmanifest']), /spans disks/u);
    });

    it('reads a stored entry and a deflated one, by the name in lower case', () => {
      const found = readZipEntries(
        zip([
          { name: 'Extension.VsixManifest', data: 'stored' },
          { name: 'extension/package.json', data: 'deflated'.repeat(100), deflate: true },
        ]),
        ['extension.vsixmanifest', 'extension/package.json'],
      );

      assert.equal(found.get('extension.vsixmanifest')?.toString(), 'stored');
      assert.equal(found.get('extension/package.json')?.toString(), 'deflated'.repeat(100));
    });
  });

  describe('the manifest', () => {
    const plain = { id: NUGET.name, version: '0.2.0', preRelease: false };

    it('refuses what another XML reader could read another way', () => {
      for (const [what, text] of [
        [
          'a second Identity',
          vsixManifest({
            ...plain,
            extra: `<Identity Id="top-marks-go-package-manager" Version="0.2.0" Publisher="${PUBLISHER}" />`,
          }),
        ],
        [
          'an Identity in a comment',
          vsixManifest({ ...plain, extra: '<!-- <Identity Id="x" /> -->' }),
        ],
        ['CDATA', vsixManifest({ ...plain, extra: '<![CDATA[ x ]]>' })],
        [
          'a document type',
          vsixManifest(plain).replace('?>', '?><!DOCTYPE x [<!ENTITY p "SomeoneElse">]>'),
        ],
        [
          'an entity in the identity',
          vsixManifest({ ...plain, publisher: 'Top&amp;MarksDevelopment' }),
        ],
        [
          'a prefixed Identity',
          vsixManifest({
            ...plain,
            identity: `<x:Identity xmlns:x="urn:x" Id="${NUGET.name}" Version="0.2.0" Publisher="${PUBLISHER}" />`,
          }),
        ],
        [
          'a single-quoted attribute',
          vsixManifest({
            ...plain,
            identity: `<Identity Id='${NUGET.name}' Version="0.2.0" Publisher="${PUBLISHER}" />`,
          }),
        ],
        [
          'an attribute given twice',
          vsixManifest({
            ...plain,
            identity: `<Identity Id="${NUGET.name}" Version="0.2.0" Publisher="${PUBLISHER}" Publisher="SomeoneElse" />`,
          }),
        ],
        [
          'a pre-release flag set to false',
          vsixManifest({
            ...plain,
            extra: '<Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="false" />',
          }),
        ],
        [
          'two pre-release flags',
          vsixManifest({
            ...plain,
            preRelease: true,
            extra: '<Property Id="Microsoft.VisualStudio.Code.PreRelease" Value="true" />',
          }),
        ],
        ['another encoding', vsixManifest(plain).replace('utf-8', 'utf-16')],
      ] as const) {
        assert.throws(() => readVsixManifest(text), Error, what);
      }
    });

    it('refuses a VSIX for one platform, as each this makes is universal', () => {
      assert.throws(
        () =>
          readVsixManifest(
            vsixManifest({
              ...plain,
              identity: `<Identity Id="${NUGET.name}" Version="0.2.0" Publisher="${PUBLISHER}" TargetPlatform="linux-x64" />`,
            }),
          ),
        /names a target platform/u,
      );
      assert.doesNotThrow(() => readVsixManifest(vsixManifest(plain)));
    });
  });

  it('runs on Node.js alone, so the token job installs nothing for it', () => {
    for (const script of ['check-vsix.mjs', 'release-plan.mjs']) {
      const text = readFileSync(path.join(__dirname, '..', '..', '..', 'scripts', script), 'utf8');

      for (const [, from] of text.matchAll(/^import\b[^;]*?from '([^']+)';$/gmu)) {
        assert.match(from ?? '', /^node:|^\.\/release-plan\.mjs$/u, `${script}: ${from ?? ''}`);
      }
    }
  });
});
