import { createOsvRecordReader } from '../../../../src/family/extension/osvRecords';
import { parseVersion, compareVersions } from './versions';

export { isAdvisoryId, MAX_TITLE } from '../../../../src/family/extension/osvRecords';
export type {
  Advisory,
  Assessment,
  Finding,
  Verdict,
} from '../../../../src/family/extension/osvRecords';

/**
 * crates.io's OSV records: names are lower case with `-` for `_`, versions are semver, and OSV's
 * `0` ("from the first version") has no spelling as a semver version, so it is the lowest
 * pre-release of `0.0.0`. The rules of reading a record are the family's.
 */
export const { affects, assess, parseAdvisory } = createOsvRecordReader({
  compareVersions,
  eventVersion: (version) => (version === '0' ? '0.0.0-0' : version),
  isVersion: (text) => parseVersion(text) !== undefined,
  maxNameLength: 64,
  name: 'crates.io',
  normaliseName: (name) => name.toLowerCase().replaceAll('_', '-'),
  spellings: (version) => [version],
});
