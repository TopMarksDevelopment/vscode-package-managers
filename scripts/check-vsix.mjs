// Checks, in Publish's token job and before anything is published, that every VSIX the build made
// is what the commit says it is. vsce and ovsx take the publisher and the extension they publish
// from inside each file, and vsce's credential is good for the whole publisher, so a build that was
// compromised could otherwise put another extension of the publisher, or another version or
// channel, in a file with an allowed name.
//
// What is expected comes from the commit this job checked out, which the build cannot change:
// `extensions/*/package.json`, and the plan, which the build decides before it installs or runs
// anything. Each entry of the plan is checked, and each registry's plan against it, and then every
// file in `dist/`, and only when all of them pass does the run go on to publish. Nothing is
// installed for this: it uses Node.js alone, and reads the two files it needs from each archive
// itself, refusing an archive that is not plainly one (two entries with one name, an entry that is
// encrypted, ZIP64), so that what it reads is what vsce and the registries read.
//
//   node scripts/check-vsix.mjs    reads PLAN, MARKETPLACE_PLAN, OPEN_VSX_PLAN,
//                                  `extensions/*/package.json` and `dist/`, and exits 1 with every
//                                  problem it found, or 0 when there is none

import { Buffer } from 'node:buffer';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { crc32, inflateRawSync } from 'node:zlib';

import { isPreRelease, readManifests, vsixName } from './release-plan.mjs';

const VSIX_MANIFEST = 'extension.vsixmanifest';
const PACKAGE_JSON = 'extension/package.json';
const PRE_RELEASE_PROPERTY = 'Microsoft.VisualStudio.Code.PreRelease';
const LARGEST_MANIFEST = 1024 * 1024;

const END_OF_DIRECTORY = 0x06054b50;
const DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_ENTRY = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

/** major.minor.patch with no leading zero, which is all the Marketplace takes. */
const VERSION = '(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)\\.(?:0|[1-9][0-9]*)';
const ENTRY = new RegExp(`^(pre-release|release):([a-z0-9-]+-${VERSION}\\.vsix)$`, 'u');

/**
 * The plan's entries, or the problems with its shape.
 *
 * @param {string} plan `pre-release:<file>` and `release:<file>` entries, separated by spaces
 * @param {boolean} [mayBeEmpty] whether a plan with no entry is one: a registry's may be
 * @returns {{ entries: { preRelease: boolean, file: string }[], problems: string[] }}
 */
export function parsePlan(plan, mayBeEmpty = false) {
  const words = plan.split(/[ \t]+/u).filter((word) => word !== '');
  const problems = [];
  const entries = [];

  if (words.length === 0 && !mayBeEmpty) {
    problems.push('The build did not decide what to publish.');
  }

  for (const word of words) {
    const match = ENTRY.exec(word);

    if (!match) {
      problems.push(`The plan holds ${JSON.stringify(word)}, which is not an entry.`);
    } else if (entries.some(({ file }) => file === match[2])) {
      problems.push(`The plan names ${match[2]} twice.`);
    } else {
      entries.push({ preRelease: match[1] === 'pre-release', file: match[2] ?? '' });
    }
  }

  return { entries, problems };
}

/**
 * Reads the named entries of a ZIP archive from its central directory, as vsce's reader and the
 * Marketplace do, after checking that the whole directory is plain: one disk, no ZIP64, no two
 * entries whose names differ only in case, no name with a backslash or a leading slash. A named
 * entry must be stored or deflated, not encrypted, at most 1 MB, and match its CRC.
 *
 * @param {Uint8Array} archive
 * @param {readonly string[]} wanted names in lower case
 * @returns {Map<string, Buffer>} by name in lower case; a wanted name that is absent is left out
 */
export function readZipEntries(archive, wanted) {
  const zip = Buffer.from(archive.buffer, archive.byteOffset, archive.byteLength);
  const refuse = (why) => new Error(`it is not a plain ZIP archive: ${why}`);
  let end = -1;

  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at -= 1) {
    if (
      zip.readUInt32LE(at) === END_OF_DIRECTORY &&
      at + 22 + zip.readUInt16LE(at + 20) === zip.length
    ) {
      end = at;
      break;
    }
  }

  if (end < 0) {
    throw refuse('it has no end of central directory');
  }

  const count = zip.readUInt16LE(end + 10);
  const size = zip.readUInt32LE(end + 12);
  const start = zip.readUInt32LE(end + 16);

  if (zip.readUInt16LE(end + 4) !== 0 || zip.readUInt16LE(end + 6) !== 0) {
    throw refuse('it spans disks');
  }
  if (
    zip.readUInt16LE(end + 8) !== count ||
    count === 0xffff ||
    size === 0xffffffff ||
    start === 0xffffffff
  ) {
    throw refuse('it is ZIP64, or its entry counts disagree');
  }
  if (start + size !== end) {
    throw refuse('its central directory is not where its end says');
  }

  const seen = new Set();
  const found = new Map();
  let at = start;

  for (let index = 0; index < count; index += 1) {
    if (at + 46 > end || zip.readUInt32LE(at) !== DIRECTORY_ENTRY) {
      throw refuse('an entry of its central directory is malformed');
    }

    const flags = zip.readUInt16LE(at + 8);
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const compressed = zip.readUInt32LE(at + 20);
    const uncompressed = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
    const nameBytes = zip.subarray(at + 46, at + 46 + nameLength);
    const local = zip.readUInt32LE(at + 42);

    if (next > end) {
      throw refuse('an entry of its central directory runs past it');
    }

    const name = nameBytes.toString(flags & 0x800 ? 'utf8' : 'latin1');
    const key = name.toLowerCase();

    if (name === '' || /[\\\0]/u.test(name) || name.startsWith('/')) {
      throw refuse(`it holds an entry named ${JSON.stringify(name)}`);
    }
    if (seen.has(key)) {
      throw refuse(`it holds two entries named ${JSON.stringify(key)}`);
    }
    seen.add(key);

    if (wanted.includes(key)) {
      if (flags & 0x1) {
        throw refuse(`${name} is encrypted`);
      }
      if (method !== STORED && method !== DEFLATED) {
        throw refuse(`${name} is compressed in a way a VSIX is not`);
      }
      if (uncompressed > LARGEST_MANIFEST) {
        throw refuse(`${name} is larger than 1 MB`);
      }
      if (local + 30 > start || zip.readUInt32LE(local) !== LOCAL_ENTRY) {
        throw refuse(`${name} has no local header where the directory says`);
      }

      const localNameLength = zip.readUInt16LE(local + 26);
      const data = local + 30 + localNameLength + zip.readUInt16LE(local + 28);

      if (!zip.subarray(local + 30, local + 30 + localNameLength).equals(nameBytes)) {
        throw refuse(`${name} has another name in its local header`);
      }
      if (data + compressed > start) {
        throw refuse(`${name} runs into the central directory`);
      }

      const stored = zip.subarray(data, data + compressed);
      let content;

      try {
        content =
          method === STORED
            ? Buffer.from(stored)
            : inflateRawSync(stored, { maxOutputLength: LARGEST_MANIFEST + 1 });
      } catch {
        throw refuse(`${name} cannot be inflated`);
      }

      if (content.length !== uncompressed || crc32(content) !== crc) {
        throw refuse(`${name} does not match its size or CRC`);
      }

      found.set(key, content);
    }

    at = next;
  }

  if (at !== end) {
    throw refuse('its central directory holds more than its entries');
  }

  return found;
}

/**
 * The identity a VSIX manifest gives, read strictly: the text vsce writes, with one `Identity`
 * element and nothing (a comment, CDATA, a document type) that another XML reader could read
 * differently from this one.
 *
 * @param {string} text
 * @returns {{ publisher: string, id: string, version: string, preRelease: boolean }}
 */
export function readVsixManifest(text) {
  const declaration = '<?xml version="1.0" encoding="utf-8"?>';
  const refuse = (why) => new Error(`its extension.vsixmanifest ${why}`);

  if (!text.startsWith(declaration)) {
    throw refuse('does not start with the declaration vsce writes');
  }
  if (/<!|<\?|\]\]>|\0/u.test(text.slice(declaration.length))) {
    throw refuse('holds a comment, CDATA, a document type or an instruction');
  }

  const elements = [...text.matchAll(/<\s*\/?\s*(?:[\w.-]+:)?identity\b/giu)];
  const identity = /<Identity((?:\s+[\w:.-]+="[^"<>&]*")*)\s*\/>/u.exec(text);

  if (elements.length !== 1 || !identity || identity.index !== elements[0]?.index) {
    throw refuse('does not hold exactly one plain Identity element');
  }

  const attributes = new Map();

  for (const [, name, value] of (identity[1] ?? '').matchAll(/\s+([\w:.-]+)="([^"]*)"/gu)) {
    if (attributes.has(name)) {
      throw refuse(`gives the Identity two ${name} attributes`);
    }
    attributes.set(name, value);
  }

  // Every VSIX is universal: one for a platform would be offered only there, by both registries.
  if (attributes.has('TargetPlatform')) {
    throw refuse('names a target platform, where every VSIX this makes is universal');
  }

  const [publisher, id, version] = ['Publisher', 'Id', 'Version'].map((name) => {
    const value = attributes.get(name);

    if (!value) {
      throw refuse(`gives the Identity no ${name}`);
    }

    return value;
  });

  const mentions = text.toLowerCase().split(PRE_RELEASE_PROPERTY.toLowerCase()).length - 1;
  const property = `<Property Id="${PRE_RELEASE_PROPERTY}" Value="true" />`;

  if (mentions > 1 || (mentions === 1 && !text.includes(property))) {
    throw refuse(`names ${PRE_RELEASE_PROPERTY} other than as vsce writes it`);
  }

  return {
    publisher: publisher ?? '',
    id: id ?? '',
    version: version ?? '',
    preRelease: mentions === 1,
  };
}

/**
 * What a VSIX says it is, in both the places vsce and the Marketplace read.
 *
 * @param {Uint8Array} archive
 */
export function readVsix(archive) {
  const entries = readZipEntries(archive, [VSIX_MANIFEST, PACKAGE_JSON]);
  const xml = entries.get(VSIX_MANIFEST);
  const json = entries.get(PACKAGE_JSON);

  if (!xml || !json) {
    throw new Error(`it holds no ${xml ? PACKAGE_JSON : VSIX_MANIFEST}`);
  }

  let manifest;

  try {
    manifest = JSON.parse(json.toString('utf8'));
  } catch {
    throw new Error(`its ${PACKAGE_JSON} is not JSON`);
  }

  return {
    packageJson: {
      publisher: manifest?.publisher,
      name: manifest?.name,
      version: manifest?.version,
    },
    vsixManifest: readVsixManifest(xml.toString('utf8')),
  };
}

/**
 * Every problem with the plan and the files, so that one bad entry stops the whole run before
 * anything is published, not after the entries before it went out.
 *
 * @param {{
 *   plan: string,
 *   registries: Readonly<Record<string, string>>,
 *   extensions: readonly { publisher: string, name: string, version: string }[],
 *   files: ReadonlyMap<string, Uint8Array>,
 * }} input `plan` every entry any registry publishes; `registries` each registry's plan, by the
 * name a message gives it; `extensions` from the commit; `files` every file in `dist/`, by name
 * @returns {string[]} empty when everything matches
 */
export function checkVsixFiles({ plan, registries, extensions, files }) {
  const { entries, problems } = parsePlan(plan);
  const sameEntry = (a) => (b) => a.file === b.file && a.preRelease === b.preRelease;
  const registryEntries = Object.entries(registries).flatMap(([registry, registryPlan]) => {
    const parsed = parsePlan(registryPlan, true);

    problems.push(...parsed.problems.map((problem) => `${registry}: ${problem}`));

    return parsed.entries.map((entry) => ({ registry, entry }));
  });

  // A registry publishes only what is checked here, and the release lists only what was published.
  for (const { registry, entry } of registryEntries) {
    if (!entries.some(sameEntry(entry))) {
      problems.push(`${registry}'s plan holds ${entry.file}, which the plan does not, as it is.`);
    }
  }
  for (const entry of entries) {
    if (!registryEntries.some((other) => sameEntry(entry)(other.entry))) {
      problems.push(`The plan holds ${entry.file}, which no registry's plan publishes.`);
    }
  }
  const byFile = new Map(
    extensions.map((extension) => [vsixName(extension.name, extension.version), extension]),
  );

  for (const { preRelease, file } of entries) {
    const extension = byFile.get(file);

    if (!extension) {
      problems.push(`The plan names ${file}, which no extension of this commit packages to.`);
    } else if (isPreRelease(extension.name, extension.version) !== preRelease) {
      problems.push(
        `The plan publishes ${file} as a ${preRelease ? 'pre-release' : 'release'}, which its version is not.`,
      );
    } else if (!files.has(file)) {
      problems.push(`The plan names ${file}, which the build did not make.`);
    }
  }

  for (const [file, archive] of files) {
    const extension = byFile.get(file);

    if (!extension) {
      problems.push(`${file} is not a file this commit packages.`);
      continue;
    }

    let found;

    try {
      found = readVsix(archive);
    } catch (error) {
      problems.push(
        `${file} could not be read: ${error instanceof Error ? error.message : error}.`,
      );
      continue;
    }

    const expected = {
      publisher: extension.publisher,
      name: extension.name,
      version: extension.version,
      preRelease: isPreRelease(extension.name, extension.version),
    };
    const differences = [
      ['package.json publisher', found.packageJson.publisher, expected.publisher],
      ['package.json name', found.packageJson.name, expected.name],
      ['package.json version', found.packageJson.version, expected.version],
      ['manifest Publisher', found.vsixManifest.publisher, expected.publisher],
      ['manifest Id', found.vsixManifest.id, expected.name],
      ['manifest Version', found.vsixManifest.version, expected.version],
      ['manifest pre-release flag', found.vsixManifest.preRelease, expected.preRelease],
    ].filter(([, actual, wanted]) => actual !== wanted);

    for (const [what, actual, wanted] of differences) {
      problems.push(
        `${file} has ${what} ${JSON.stringify(actual)}, where this commit has ${JSON.stringify(wanted)}.`,
      );
    }
  }

  return problems;
}

function main() {
  const files = new Map();

  for (const name of readdirSync('dist')) {
    const file = path.join('dist', name);

    // A link or folder is no file the build makes; it is reported as such, not followed.
    files.set(name, lstatSync(file).isFile() ? readFileSync(file) : new Uint8Array());
  }

  const problems = checkVsixFiles({
    plan: process.env.PLAN ?? '',
    registries: {
      'The Marketplace': process.env.MARKETPLACE_PLAN ?? '',
      'Open VSX': process.env.OPEN_VSX_PLAN ?? '',
    },
    extensions: readManifests(),
    files,
  });

  if (problems.length > 0) {
    for (const problem of problems) {
      console.error(problem);
    }
    console.error('Nothing was published.');
    process.exitCode = 1;
    return;
  }

  console.log(
    `Every VSIX (${files.size}) is what this commit makes, and the plan names only them.`,
  );
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main();
}
