// Decides what a publish run sends to each registry, the Visual Studio Marketplace and Open VSX
// (CONTRIBUTING.md, "Releases"): each extension whose exact version that registry does not have yet,
// on the channel its own version names (an odd minor is a pre-release, an even minor a release),
// with what the others depend on first. A registry refuses a version it already has, so an extension
// it has is left out of its plan rather than failing the run, and each registry is planned on its
// own: a run that failed on one can be run again without publishing to the other again.
//
// Everything that could leave a release half-published is refused here, before anything is built:
//
// - Either registry cannot be read.
// - An extension whose version is lower than the highest a registry has of it, on either channel, is
//   refused: the registry would refuse it mid-run, possibly after the container has gone out.
// - A manager depends on the container by its ID alone, so a manager released on the release
//   channel needs a release of the container on the same registry, published in this run or already
//   there. Without one, VS Code would install the container's pre-release beside it, or nothing.
// - A GitHub release is marked as a pre-release exactly when everything it publishes is one.
// - A run that would publish and has nothing new for either registry is a mistake, not a success.
// - Open VSX has no namespace whose name is each publisher, case and all: its trusted publishing
//   compares the two case-sensitively, so a mismatch would be refused mid-run.
// - A run that would publish to Open VSX an extension it has no version of: Open VSX registers a
//   trusted publisher only for an extension it has, so the first version is published by hand.
//
//   node scripts/release-plan.mjs    asks both registries which versions they have, prints the
//                                    plan, and writes `marketplace=`, `openvsx=` and `publish=`
//                                    <entries> to $GITHUB_OUTPUT when it is set
//
// Each entry is `pre-release:<file>` or `release:<file>`, separated by spaces and in the order to
// publish; <file> is the VSIX `npm run package` writes to `dist/`. `marketplace` and `openvsx` are
// each registry's plan; `publish` is every file either of them publishes, once, in an order that
// suits both, for the checks and the GitHub release. RELEASE_PRERELEASE is the GitHub release's flag,
// `true` or `false`, or empty when the run publishes no release (a test run). PUBLISH is `true` when the run
// will publish; a run that will not (a test run) may have nothing new.

import { appendFileSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL, URLSearchParams } from 'node:url';

const MARKETPLACE = 'https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery';
const OPEN_VSX = 'https://open-vsx.org/api';
// Entries of one query page; the registry serves at least this many.
const OPEN_VSX_PAGE = 1000;

/** What each registry is called in a message, by the key its plan has. */
export const REGISTRIES = /** @type {const} */ ({
  marketplace: 'the Marketplace',
  openVsx: 'Open VSX',
});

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
 * The address of one page of every version Open VSX has of one extension, on every target platform.
 * The query matches the ID without regard to case.
 *
 * @param {string} id `publisher.name`
 * @param {number} offset how many of its entries earlier pages held
 */
export function openVsxQuery(id, offset) {
  const query = new URLSearchParams({
    extensionId: id,
    includeAllVersions: 'true',
    size: String(OPEN_VSX_PAGE),
    offset: String(offset),
  });

  return `${OPEN_VSX}/-/query?${query}`;
}

/**
 * One page of the versions Open VSX has of one extension; none when it does not list it. An answer
 * that is not the shape a query returns is refused rather than read as "none".
 *
 * @param {string} id `publisher.name`, as asked
 * @param {unknown} answer Open VSX's answer, parsed
 * @returns {{ versions: { version: string, preRelease: boolean }[], received: number, total: number }}
 * `received` is how many entries the page held, `total` how many all the pages hold
 */
export function readOpenVsx(id, answer) {
  const unreadable = (why) =>
    new Error(`Open VSX's answer could not be read (${why}), so nothing was published.`);
  const result = /** @type {any} */ (answer);

  if (typeof result?.error === 'string') {
    throw unreadable(`it answered with an error: ${result.error}`);
  }

  const extensions = result?.extensions;

  if (!Array.isArray(extensions) || !Number.isInteger(result.totalSize)) {
    throw unreadable('it holds no list of extensions');
  }

  const versions = [];

  for (const extension of extensions) {
    const { namespace, name, version, preRelease } = extension ?? {};

    if (typeof namespace !== 'string' || typeof name !== 'string') {
      throw unreadable('an extension has no namespace or name');
    }

    if (`${namespace}.${name}`.toLowerCase() !== id.toLowerCase()) {
      continue;
    }

    // Unlike the Marketplace, Open VSX says `false` on a release, so anything else is not read as one.
    if (typeof version !== 'string' || typeof preRelease !== 'boolean') {
      throw unreadable(`a version of ${namespace}.${name} has no number or channel`);
    }

    // One entry for each target platform of a version; each says the same of the version.
    if (!versions.some((known) => known.version === version)) {
      versions.push({ version, preRelease });
    }
  }

  return { versions, received: extensions.length, total: result.totalSize };
}

/**
 * Refuses a publisher that is not the exact name of an Open VSX namespace. Open VSX finds a
 * namespace without regard to case, but its trusted publishing compares the publisher in each VSIX
 * with the namespace's name case-sensitively (eclipse-openvsx/openvsx#2279), and would refuse the
 * file mid-run.
 *
 * @param {string} publisher as each `package.json` names it
 * @param {number} status the HTTP status of `GET /api/<publisher>`
 * @param {unknown} answer its body, parsed
 */
export function checkOpenVsxNamespace(publisher, status, answer) {
  const name = /** @type {any} */ (answer)?.name;

  if (status === 404) {
    throw new Error(
      `Open VSX has no namespace ${publisher}, so nothing was published. Create it, and publish ` +
        'each extension once by hand (CONTRIBUTING.md, "Releases").',
    );
  }

  if (status !== 200 || typeof name !== 'string') {
    throw new Error(
      `Open VSX's namespace ${publisher} could not be read (HTTP ${status}), so nothing was published.`,
    );
  }

  if (name !== publisher) {
    throw new Error(
      `The publisher is ${publisher} but Open VSX's namespace is ${name}, which its trusted ` +
        'publishing would refuse, so nothing was published. Make the case of the two the same.',
    );
  }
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
 * @typedef {ReadonlyMap<string, readonly { version: string, preRelease: boolean }[]>} Published
 * @typedef {keyof typeof REGISTRIES} Registry
 */

const describe = ({ name, version, preRelease }) =>
  `${name} ${version} (${preRelease ? 'pre-release' : 'release'})`;
const describeVersion = ({ version, preRelease }) =>
  `${version} (${preRelease ? 'pre-release' : 'release'})`;

/**
 * @param {readonly Entry[]} entries
 * @param {(entry: Entry) => readonly string[]} dependenciesOf
 * @returns {Entry[]} what another entry depends on first, so it is there when that one lands
 */
function inDependencyOrder(entries, dependenciesOf) {
  const inRun = (id) => entries.find((entry) => entry.id.toLowerCase() === id.toLowerCase());
  const ordered = [];
  let waiting = entries;

  while (waiting.length > 0) {
    const ready = waiting.filter((entry) =>
      dependenciesOf(entry).every((dependency) => {
        const needed = inRun(dependency);
        return !needed || ordered.includes(needed);
      }),
    );

    if (ready.length === 0) {
      throw new Error(
        `These extensions depend on each other in a circle: ${waiting.map(describe).join(', ')}.`,
      );
    }

    ordered.push(...ready);
    waiting = waiting.filter((entry) => !ready.includes(entry));
  }

  return ordered;
}

/**
 * @param {{
 *   extensions: readonly Extension[],
 *   published: Record<Registry, Published>,
 *   releasePrerelease: boolean | undefined,
 *   publishing: boolean,
 * }} input `published` as {@link readMarketplace} and {@link readOpenVsx} return it, for every
 * extension and dependency, by registry
 * @returns {Record<Registry, { publish: Entry[], unchanged: Entry[] }> & { publish: Entry[] }}
 * each registry's plan, `publish` in the order to publish it; and `publish`, every entry either
 * registry publishes, once, in an order that suits both
 */
export function releasePlan({ extensions, published, releasePrerelease, publishing }) {
  if (extensions.length === 0) {
    throw new Error('There is no extension to publish.');
  }

  const registries = /** @type {Registry[]} */ (Object.keys(REGISTRIES));
  const entries = extensions.map(({ id, name, version }) => ({
    id,
    name,
    version,
    preRelease: isPreRelease(name, version),
    file: vsixName(name, version),
  }));
  const dependenciesOf = (entry) =>
    extensions.find(({ id }) => id === entry.id)?.dependencies ?? [];
  const on = (registry, id) => published[registry].get(id.toLowerCase()) ?? [];
  const plans = Object.fromEntries(
    registries.map((registry) => {
      const isPublished = (entry) =>
        on(registry, entry.id).some(({ version }) => version === entry.version);

      return [
        registry,
        {
          fresh: entries.filter((entry) => !isPublished(entry)),
          unchanged: entries.filter(isPublished),
        },
      ];
    }),
  );
  const fresh = entries.filter((entry) =>
    registries.some((registry) => plans[registry].fresh.includes(entry)),
  );

  if (fresh.length === 0) {
    if (publishing) {
      throw new Error(
        'There is nothing to publish: every extension is at a version ' +
          `${registries.map((registry) => REGISTRIES[registry]).join(' and ')} already have ` +
          `(${entries.map(describe).join(', ')}). Raise the version of each extension to release.`,
      );
    }

    return {
      ...Object.fromEntries(
        registries.map((registry) => [registry, { publish: [], unchanged: entries }]),
      ),
      publish: [],
    };
  }

  const behind = registries.flatMap((registry) =>
    plans[registry].fresh.flatMap((entry) => {
      const highest = on(registry, entry.id)
        .filter(({ version }) => /^\d+\.\d+\.\d+$/u.test(version))
        .reduce(
          (top, candidate) =>
            top === undefined || compareVersions(candidate.version, top.version) > 0
              ? candidate
              : top,
          undefined,
        );

      return highest && compareVersions(entry.version, highest.version) < 0
        ? [
            `${entry.name} ${entry.version} is lower than ${describeVersion(highest)}, which ` +
              `${REGISTRIES[registry]} already has`,
          ]
        : [];
    }),
  );

  if (behind.length > 0) {
    throw new Error(
      `Nothing was published: ${behind.join('; ')}. A registry refuses to go back from the highest ` +
        'version it has: raise the version.',
    );
  }

  // Open VSX registers a trusted publisher only for an extension it already has, so a file of an
  // extension it has no version of would be refused there, after the Marketplace had taken it.
  const unregistered = publishing
    ? plans.openVsx.fresh.filter((entry) => on('openVsx', entry.id).length === 0)
    : [];

  if (unregistered.length > 0) {
    throw new Error(
      `Nothing was published: Open VSX has no version of ${unregistered
        .map(({ id }) => id)
        .join(', ')}, so it can have no trusted publisher there and would refuse it. Publish ` +
        'a version of each once by hand and register its trusted publisher (CONTRIBUTING.md, ' +
        '"Open VSX"), then run Publish again.',
    );
  }

  const problems = [];

  for (const registry of registries) {
    const inRun = (id) =>
      plans[registry].fresh.find((entry) => entry.id.toLowerCase() === id.toLowerCase());
    const label = REGISTRIES[registry];

    for (const entry of plans[registry].fresh) {
      for (const dependency of dependenciesOf(entry)) {
        const there = on(registry, dependency);
        const alongside = inRun(dependency);

        if (!alongside && there.length === 0) {
          problems.push(
            `${describe(entry)} needs ${dependency}, which is neither in this run nor on ${label}`,
          );
        } else if (
          !entry.preRelease &&
          !(alongside && !alongside.preRelease) &&
          !there.some(({ preRelease }) => !preRelease)
        ) {
          problems.push(
            `${describe(entry)} is a release and needs a release of ${dependency}, which is not in ` +
              `this run nor on ${label}`,
          );
        }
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

  return {
    ...Object.fromEntries(
      registries.map((registry) => [
        registry,
        {
          publish: inDependencyOrder(plans[registry].fresh, dependenciesOf),
          unchanged: plans[registry].unchanged,
        },
      ]),
    ),
    publish: inDependencyOrder(fresh, dependenciesOf),
  };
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

/**
 * @typedef {(url: string, init: RequestInit) => Promise<Response>} Fetch
 */

/**
 * @param {string} registry the registry, as a message names it
 * @param {string} url
 * @param {RequestInit} init
 * @param {Fetch} fetchImpl
 * @returns {Promise<{ status: number, answer: unknown }>} the answer parsed, or a failure that says
 * nothing was published
 */
async function ask(registry, url, init, fetchImpl) {
  const who = registry.charAt(0).toUpperCase() + registry.slice(1);
  let response;

  try {
    response = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(60_000) });
  } catch (error) {
    throw new Error(
      `${who} could not be reached (${error instanceof Error ? error.message : error}), ` +
        'so nothing was published.',
      { cause: error },
    );
  }

  try {
    return { status: response.status, answer: await response.json() };
  } catch (error) {
    throw new Error(
      `${who} answered HTTP ${response.status}, not with JSON, so nothing was published.`,
      { cause: error },
    );
  }
}

/** @param {string} registry @param {{ status: number, answer: unknown }} reply */
function answerOf(registry, { status, answer }) {
  if (status < 200 || status > 299) {
    const who = registry.charAt(0).toUpperCase() + registry.slice(1);
    throw new Error(`${who} answered HTTP ${status}, so nothing was published.`);
  }

  return answer;
}

/**
 * @param {readonly string[]} ids `publisher.name`
 * @param {Fetch} fetchImpl
 */
export async function askMarketplace(ids, fetchImpl) {
  const reply = await ask(
    REGISTRIES.marketplace,
    MARKETPLACE,
    {
      method: 'POST',
      headers: {
        Accept: `application/json;api-version=${API_VERSION}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(marketplaceQuery(ids)),
    },
    fetchImpl,
  );

  return readMarketplace(ids, answerOf(REGISTRIES.marketplace, reply));
}

/**
 * Every version Open VSX has of each extension, a page at a time.
 *
 * @param {readonly string[]} ids `publisher.name`
 * @param {Fetch} fetchImpl
 * @returns {Promise<Map<string, { version: string, preRelease: boolean }[]>>} by the ID in lower case
 */
export async function askOpenVsx(ids, fetchImpl) {
  const found = new Map();

  for (const id of ids) {
    const versions = [];
    let offset = 0;

    for (;;) {
      const reply = await ask(
        REGISTRIES.openVsx,
        openVsxQuery(id, offset),
        { headers: { Accept: 'application/json' } },
        fetchImpl,
      );
      const page = readOpenVsx(id, answerOf(REGISTRIES.openVsx, reply));

      for (const entry of page.versions) {
        if (!versions.some(({ version }) => version === entry.version)) {
          versions.push(entry);
        }
      }

      offset += page.received;

      if (offset >= page.total) {
        break;
      }

      if (page.received === 0) {
        throw new Error(
          `Open VSX's answer could not be read (it lists ${page.total} entries of ${id} but gave ` +
            `none after ${offset}), so nothing was published.`,
        );
      }
    }

    found.set(id.toLowerCase(), versions);
  }

  return found;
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

/**
 * Plans the run from both registries, checks Open VSX's namespaces, prints the plan and writes it
 * to `GITHUB_OUTPUT` when that is set.
 *
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   fetch?: Fetch,
 *   manifests?: ReturnType<typeof readManifests>,
 *   log?: (line: string) => void,
 * }} [options] what the script uses; each is the real one unless given
 */
export async function main({
  env = process.env,
  fetch: fetchImpl = fetch,
  manifests = readManifests(),
  log = console.log,
} = {}) {
  const extensions = manifests.map(({ publisher, name, version, dependencies }) => ({
    id: `${publisher}.${name}`,
    name,
    version,
    dependencies,
  }));
  const ids = [...new Set(extensions.flatMap(({ id, dependencies }) => [id, ...dependencies]))];
  const [marketplace, openVsx] = await Promise.all([
    askMarketplace(ids, fetchImpl),
    askOpenVsx(ids, fetchImpl),
  ]);
  const plan = releasePlan({
    extensions,
    published: { marketplace, openVsx },
    releasePrerelease: parseReleaseFlag(env.RELEASE_PRERELEASE),
    publishing: parsePublishFlag(env.PUBLISH),
  });
  const toOpenVsx = new Set(
    manifests
      .filter(({ name }) => plan.openVsx.publish.some((entry) => entry.name === name))
      .map(({ publisher }) => publisher),
  );

  for (const publisher of toOpenVsx) {
    const { status, answer } = await ask(
      REGISTRIES.openVsx,
      `${OPEN_VSX}/${encodeURIComponent(publisher)}`,
      { headers: { Accept: 'application/json' } },
      fetchImpl,
    );
    checkOpenVsxNamespace(publisher, status, answer);
  }

  for (const registry of /** @type {(keyof typeof REGISTRIES)[]} */ (Object.keys(REGISTRIES))) {
    for (const { name, version, preRelease } of plan[registry].publish) {
      log(
        `Publishing ${name} ${version} to ${REGISTRIES[registry]} as a ` +
          `${preRelease ? 'pre-release' : 'release'}.`,
      );
    }
    for (const { name, version } of plan[registry].unchanged) {
      log(`Leaving out ${name} ${version}: ${REGISTRIES[registry]} already has it.`);
    }
  }

  if (env.GITHUB_OUTPUT) {
    appendFileSync(
      env.GITHUB_OUTPUT,
      `marketplace=${formatPlan(plan.marketplace.publish)}\n` +
        `openvsx=${formatPlan(plan.openVsx.publish)}\n` +
        `publish=${formatPlan(plan.publish)}\n`,
    );
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
