// Decides what a publish run sends to the Marketplace (CONTRIBUTING.md, "Releases"): each extension
// whose exact version is not on the Marketplace yet, on the channel its own version names (an odd
// minor is a pre-release, an even minor a release), with what the others depend on first. The
// Marketplace refuses a version it already has, so an extension that has not changed is left out
// rather than failing the run.
//
// Everything that could leave a release half-published is refused here, before anything is built:
//
// - An extension whose version is lower than the highest the Marketplace has of it, on either
//   channel, is refused: the Marketplace would refuse it mid-run, possibly after the container has
//   gone out.
// - A manager depends on the container by its ID alone, so a manager released on the release
//   channel needs a release of the container, published in this run or already on the Marketplace.
//   Without one, VS Code would install the container's pre-release beside it, or nothing.
// - A GitHub release is marked as a pre-release exactly when everything it publishes is one.
// - A run that would publish and has nothing new is a mistake, not a success.
//
//   node scripts/release-plan.mjs    asks the Marketplace which versions it has, prints the plan,
//                                    and writes `publish=<entries>` to $GITHUB_OUTPUT when it is set
//
// Each entry is `pre-release:<file>` or `release:<file>`, separated by spaces and in the order to
// publish; <file> is the VSIX `npm run package` writes to `dist/`. RELEASE_PRERELEASE is the GitHub
// release's flag, `true` or `false`, or empty when there is no release (a dispatch). PUBLISH is
// `true` when the run will publish; a run that will not (a test run) may have nothing new.

import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const MARKETPLACE = 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';

// What vsce sends and reads for `vsce show` (its `publicgalleryapi.js`), queried directly so one
// request answers for every extension and "not on the Marketplace" is told apart from "unreadable".
const API_VERSION = '3.0-preview.1';
const FILTER_BY_NAME = 7;
const INCLUDE_VERSIONS = 1;
const INCLUDE_VERSION_PROPERTIES = 16;
const PRE_RELEASE_PROPERTY = 'Microsoft.VisualStudio.Code.PreRelease';

/**
 * @param {string} name
 * @param {string} version
 * @returns {boolean} whether the version is a pre-release: an odd minor is one
 */
export function isPreRelease(name, version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(version);

  if (!match) {
    throw new Error(
      `${name} is at ${version}, which the Marketplace does not take: it must be major.minor.patch.`,
    );
  }

  return Number(match[2]) % 2 === 1;
}

/**
 * The file `npm run package` writes for an extension, in `dist/`.
 *
 * @param {string} name
 * @param {string} version
 */
export function vsixName(name, version) {
  return `${name}-${version}.vsix`;
}

/**
 * The body of one Marketplace query for every extension named.
 *
 * @param {readonly string[]} ids `publisher.name`
 */
export function marketplaceQuery(ids) {
  return {
    filters: [
      {
        criteria: ids.map((id) => ({ filterType: FILTER_BY_NAME, value: id })),
        pageNumber: 1,
        pageSize: ids.length,
      },
    ],
    assetTypes: [],
    flags: INCLUDE_VERSIONS | INCLUDE_VERSION_PROPERTIES,
  };
}

/**
 * The versions the Marketplace has of each extension asked for; an extension it does not list has
 * none. An answer that is not the shape a query returns is refused rather than read as "none".
 *
 * @param {readonly string[]} ids `publisher.name`, as asked
 * @param {unknown} answer the Marketplace's answer, parsed
 * @returns {Map<string, { version: string, preRelease: boolean }[]>} by the ID in lower case
 */
export function readMarketplace(ids, answer) {
  const unreadable = (why) =>
    new Error(`The Marketplace's answer could not be read (${why}), so nothing was published.`);
  const result = /** @type {any} */ (answer);

  if (result?.errorCode !== undefined) {
    throw unreadable(`it answered with an error: ${String(result.message)}`);
  }

  const extensions = result?.results?.[0]?.extensions;

  if (!Array.isArray(extensions)) {
    throw unreadable('it holds no list of extensions');
  }

  const found = new Map(ids.map((id) => [id.toLowerCase(), []]));

  for (const extension of extensions) {
    const publisher = extension?.publisher?.publisherName;
    const name = extension?.extensionName;

    if (typeof publisher !== 'string' || typeof name !== 'string') {
      throw unreadable('an extension has no publisher or name');
    }

    const versions = found.get(`${publisher}.${name}`.toLowerCase());

    if (!versions) {
      continue;
    }

    if (!Array.isArray(extension.versions)) {
      throw unreadable(`${publisher}.${name} has no list of versions`);
    }

    for (const entry of extension.versions) {
      if (typeof entry?.version !== 'string') {
        throw unreadable(`a version of ${publisher}.${name} has no number`);
      }

      // As vsce reads it: the property is there on a pre-release and absent on a release.
      const properties = Array.isArray(entry.properties) ? entry.properties : [];
      versions.push({
        version: entry.version,
        preRelease: properties.some((property) => property?.key === PRE_RELEASE_PROPERTY),
      });
    }
  }

  return found;
}

/**
 * @param {string} left major.minor.patch
 * @param {string} right major.minor.patch
 * @returns {number} negative when `left` is the lower version, by number: 0.9.0 is below 0.10.0
 */
function compareVersions(left, right) {
  const a = left.split('.').map(Number);
  const b = right.split('.').map(Number);

  for (let index = 0; index < Math.max(a.length, b.length); index += 1) {
    const difference = (a[index] ?? 0) - (b[index] ?? 0);

    if (difference !== 0) {
      return difference;
    }
  }

  return 0;
}

/**
 * @typedef {{ id: string, name: string, version: string, dependencies: readonly string[] }} Extension
 * @typedef {{ id: string, name: string, version: string, preRelease: boolean, file: string }} Entry
 */

/**
 * @param {{
 *   extensions: readonly Extension[],
 *   marketplace: ReadonlyMap<string, readonly { version: string, preRelease: boolean }[]>,
 *   releasePrerelease: boolean | undefined,
 *   publishing: boolean,
 * }} input `marketplace` as {@link readMarketplace} returns it, for every extension and dependency
 * @returns {{ publish: Entry[], unchanged: Entry[] }} `publish` in the order to publish it
 */
export function releasePlan({ extensions, marketplace, releasePrerelease, publishing }) {
  if (extensions.length === 0) {
    throw new Error('There is no extension to publish.');
  }

  const onMarketplace = (id) => marketplace.get(id.toLowerCase()) ?? [];
  const describe = ({ name, version, preRelease }) =>
    `${name} ${version} (${preRelease ? 'pre-release' : 'release'})`;
  const describeVersion = ({ version, preRelease }) =>
    `${version} (${preRelease ? 'pre-release' : 'release'})`;
  const entries = extensions.map(({ id, name, version }) => ({
    id,
    name,
    version,
    preRelease: isPreRelease(name, version),
    file: vsixName(name, version),
  }));
  const isPublished = (entry) =>
    onMarketplace(entry.id).some(({ version }) => version === entry.version);
  const fresh = entries.filter((entry) => !isPublished(entry));
  const unchanged = entries.filter(isPublished);

  if (fresh.length === 0) {
    if (publishing) {
      throw new Error(
        'There is nothing to publish: every extension is at a version the Marketplace already has ' +
          `(${unchanged.map(describe).join(', ')}). Raise the version of each extension to release.`,
      );
    }

    return { publish: [], unchanged };
  }

  const behind = fresh.flatMap((entry) => {
    const highest = onMarketplace(entry.id)
      .filter(({ version }) => /^\d+\.\d+\.\d+$/u.test(version))
      .reduce(
        (top, candidate) =>
          top === undefined || compareVersions(candidate.version, top.version) > 0
            ? candidate
            : top,
        undefined,
      );

    return highest && compareVersions(entry.version, highest.version) < 0
      ? [`${entry.name} ${entry.version} is lower than ${describeVersion(highest)}`]
      : [];
  });

  if (behind.length > 0) {
    throw new Error(
      `Nothing was published: ${behind.join('; ')}, which the Marketplace already has and would ` +
        'refuse to go back from. Raise the version.',
    );
  }

  const inRun = (id) => fresh.find((entry) => entry.id.toLowerCase() === id.toLowerCase());
  const dependenciesOf = (entry) =>
    extensions.find(({ id }) => id === entry.id)?.dependencies ?? [];
  const problems = [];

  for (const entry of fresh) {
    for (const dependency of dependenciesOf(entry)) {
      const published = onMarketplace(dependency);
      const alongside = inRun(dependency);

      if (!alongside && published.length === 0) {
        problems.push(
          `${describe(entry)} needs ${dependency}, which is neither in this run nor on the Marketplace`,
        );
      } else if (
        !entry.preRelease &&
        !(alongside && !alongside.preRelease) &&
        !published.some(({ preRelease }) => !preRelease)
      ) {
        problems.push(
          `${describe(entry)} is a release and needs a release of ${dependency}, which is not in ` +
            'this run nor on the Marketplace',
        );
      }
    }
  }

  if (problems.length > 0) {
    throw new Error(`Nothing was published: ${problems.join('; ')}.`);
  }

  if (releasePrerelease !== undefined) {
    const allPreRelease = fresh.every(({ preRelease }) => preRelease);

    if (releasePrerelease !== allPreRelease) {
      throw new Error(
        `The GitHub release is ${releasePrerelease ? '' : 'not '}marked as a pre-release, but it ` +
          `publishes ${fresh.map(describe).join(', ')}. Mark it as a pre-release exactly when ` +
          'everything it publishes is one.',
      );
    }
  }

  // What another extension in the run depends on goes first, so it is there when that one lands.
  const publish = [];
  let waiting = fresh;

  while (waiting.length > 0) {
    const ready = waiting.filter((entry) =>
      dependenciesOf(entry).every((dependency) => {
        const needed = inRun(dependency);
        return !needed || publish.includes(needed);
      }),
    );

    if (ready.length === 0) {
      throw new Error(
        `These extensions depend on each other in a circle: ${waiting.map(describe).join(', ')}.`,
      );
    }

    publish.push(...ready);
    waiting = waiting.filter((entry) => !ready.includes(entry));
  }

  return { publish, unchanged };
}

/**
 * The plan as the publish job reads it.
 *
 * @param {readonly Entry[]} publish
 */
export function formatPlan(publish) {
  return publish
    .map(({ file, preRelease }) => `${preRelease ? 'pre-release' : 'release'}:${file}`)
    .join(' ');
}

/**
 * @param {string} variable the variable's name, for the message
 * @param {string | undefined} value as the workflow sets it
 * @param {boolean} empty what an empty value means; undefined when it may not be empty
 * @returns {boolean | undefined}
 */
function parseFlag(variable, value, empty) {
  if (value === undefined || value === '') {
    return empty;
  }

  if (value === 'true' || value === 'false') {
    return value === 'true';
  }

  throw new Error(`${variable} is ${JSON.stringify(value)}; it must be true, false or empty.`);
}

/**
 * @param {string | undefined} value RELEASE_PRERELEASE as the workflow sets it
 * @returns {boolean | undefined}
 */
export function parseReleaseFlag(value) {
  return parseFlag('RELEASE_PRERELEASE', value, undefined);
}

/**
 * @param {string | undefined} value PUBLISH as the workflow sets it; empty means it will publish
 * @returns {boolean}
 */
export function parsePublishFlag(value) {
  return parseFlag('PUBLISH', value, true) ?? true;
}

async function askMarketplace(ids) {
  let response;

  try {
    response = await fetch(MARKETPLACE, {
      method: 'POST',
      headers: {
        Accept: `application/json;api-version=${API_VERSION}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(marketplaceQuery(ids)),
      signal: AbortSignal.timeout(60_000),
    });
  } catch (error) {
    throw new Error(
      `The Marketplace could not be reached (${error instanceof Error ? error.message : error}), ` +
        'so nothing was published.',
      { cause: error },
    );
  }

  if (!response.ok) {
    throw new Error(`The Marketplace answered HTTP ${response.status}, so nothing was published.`);
  }

  let answer;

  try {
    answer = await response.json();
  } catch (error) {
    throw new Error("The Marketplace's answer is not JSON, so nothing was published.", {
      cause: error,
    });
  }

  return readMarketplace(ids, answer);
}

/**
 * What each extension's `package.json` in this checkout says, for this plan and for
 * `check-vsix.mjs`.
 *
 * @returns {{ publisher: string, name: string, version: string, dependencies: string[] }[]}
 */
export function readManifests() {
  return readdirSync('extensions').map((folder) => {
    const manifest = JSON.parse(
      readFileSync(path.join('extensions', folder, 'package.json'), 'utf8'),
    );

    return {
      publisher: String(manifest.publisher),
      name: String(manifest.name),
      version: String(manifest.version),
      dependencies: (manifest.extensionDependencies ?? []).map(String),
    };
  });
}

async function main() {
  const extensions = readManifests().map(({ publisher, name, version, dependencies }) => ({
    id: `${publisher}.${name}`,
    name,
    version,
    dependencies,
  }));
  const ids = [...new Set(extensions.flatMap(({ id, dependencies }) => [id, ...dependencies]))];
  const plan = releasePlan({
    extensions,
    marketplace: await askMarketplace(ids),
    releasePrerelease: parseReleaseFlag(process.env.RELEASE_PRERELEASE),
    publishing: parsePublishFlag(process.env.PUBLISH),
  });

  for (const { name, version, preRelease } of plan.publish) {
    console.log(`Publishing ${name} ${version} as a ${preRelease ? 'pre-release' : 'release'}.`);
  }
  for (const { name, version } of plan.unchanged) {
    console.log(`Leaving out ${name} ${version}: the Marketplace already has it.`);
  }

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `publish=${formatPlan(plan.publish)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
