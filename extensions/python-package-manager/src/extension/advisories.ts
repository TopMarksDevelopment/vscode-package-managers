import { createOsvRecordReader } from '../../../../src/family/extension/osvRecords';
import { isValidPackageName, normalizeName } from '../shared/names';
import { compareVersions, parseVersion } from './versions';

export { isAdvisoryId, MAX_TITLE } from '../../../../src/family/extension/osvRecords';
export type {
  Advisory,
  Assessment,
  Finding,
  Verdict,
} from '../../../../src/family/extension/osvRecords';

/**
 * PyPI's OSV records: a name is compared normalised (PEP 503), versions are PEP 440's, and `0`,
 * which OSV writes for "from the first version", is a version of its own and the lowest. A record's
 * `versions` list writes a version as it was published, so it is looked for as written. The rules of
 * reading a record are the family's.
 */
export const { affects, assess, parseAdvisory } = createOsvRecordReader({
  compareVersions,
  eventVersion: (version) => version,
  isVersion: (text) => parseVersion(text) !== undefined,
  maxNameLength: 214,
  name: 'PyPI',
  normaliseName: (name) => (isValidPackageName(name) ? normalizeName(name) : name.toLowerCase()),
  spellings: (version) => [version],
});
