import { createOsvRecordReader } from '../../../../src/family/extension/osvRecords';
import { compareVersions, parseVersion } from './versions';

export { isAdvisoryId, MAX_TITLE } from '../../../../src/family/extension/osvRecords';
export type {
  Advisory,
  Assessment,
  Finding,
  Verdict,
} from '../../../../src/family/extension/osvRecords';

/**
 * OSV writes the versions of Go modules without the `v` (`0.3.7`), and `0` for "from the first
 * version", which has no spelling as a version of its own: it is the lowest one. A version that
 * already has a `v` is read as it is.
 */
export function withV(version: string): string {
  return version === '0' ? 'v0.0.0-0' : version.startsWith('v') ? version : `v${version}`;
}

/**
 * Go's OSV records: a module path is compared as written, case included, versions are Go's
 * (`v`-prefixed), and a record's `versions` list may write one with or without the `v`. The rules of
 * reading a record are the family's.
 */
export const { affects, assess, parseAdvisory } = createOsvRecordReader({
  compareVersions,
  eventVersion: withV,
  isVersion: (text) => parseVersion(text) !== undefined,
  maxNameLength: 512,
  name: 'Go',
  normaliseName: (name) => name,
  spellings: (version) => [version, version.slice(1)],
});
