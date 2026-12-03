import { isValidPackageName, normalizeName } from '../shared/names';
import { normalizeVersion } from './versions';

/** The archive names an sdist has been published under. */
const SDIST_ENDINGS = ['.tar.gz', '.zip', '.tar.bz2', '.tgz', '.tar.xz'];
const MAX_FILE_NAME = 512;

/** What a file of an index is, from its name alone: which version, and whether it is a wheel. */
export interface Distribution {
  /** The version in its one spelling. */
  readonly version: string;
  readonly wheel: boolean;
}

/**
 * The version a distribution file's name carries, for the project whose page lists it. A wheel is
 * `name-version(-build)?-python-abi-platform.whl`, with `-` in the name and version written as `_`;
 * an sdist is `name-version` and an ending, and an older one may keep the `-` of its name, so the
 * split is the one that leaves this project's name before it and a version after. A file that is
 * neither, or is another project's, has no version and is passed over.
 */
export function distributionOf(fileName: string, project: string): Distribution | undefined {
  if (fileName.length > MAX_FILE_NAME || !isValidPackageName(project)) {
    return undefined;
  }

  const wanted = normalizeName(project);
  const lower = fileName.toLowerCase();

  if (lower.endsWith('.whl')) {
    const parts = fileName.slice(0, -4).split('-');
    const [name, version] = parts;

    if (
      (parts.length !== 5 && parts.length !== 6) ||
      name === undefined ||
      version === undefined ||
      !isValidPackageName(name) ||
      normalizeName(name) !== wanted
    ) {
      return undefined;
    }

    const normalized = normalizeVersion(version.replaceAll('_', '-'));

    return normalized === undefined ? undefined : { version: normalized, wheel: true };
  }

  const ending = SDIST_ENDINGS.find((candidate) => lower.endsWith(candidate));

  if (ending === undefined) {
    return undefined;
  }

  return sdistVersion(fileName.slice(0, -ending.length), wanted);
}

/**
 * The version of an sdist's stem. The name is normalised as the stem is walked, once, so a stem of
 * many hyphens costs no more than its length: an index chooses its file names, and lists thousands.
 */
function sdistVersion(stem: string, wanted: string): Distribution | undefined {
  let normalized = '';
  let separated = false;

  for (let index = 0; index < stem.length && normalized.length <= wanted.length; index += 1) {
    const character = stem.charAt(index);
    const separator = character === '-' || character === '_' || character === '.';

    // A name ends with a letter or a digit, so only a hyphen straight after one can end it.
    if (character === '-' && !separated && normalized === wanted) {
      const version = normalizeVersion(stem.slice(index + 1));

      if (version !== undefined) {
        return { version, wheel: false };
      }
    }

    if (separator) {
      if (normalized.length === 0) {
        return undefined;
      }

      separated = true;
    } else if (/[A-Za-z0-9]/u.test(character)) {
      normalized += (separated ? '-' : '') + character.toLowerCase();
      separated = false;
    } else {
      return undefined;
    }
  }

  return undefined;
}
