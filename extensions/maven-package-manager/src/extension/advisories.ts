import { createOsvRecordReader } from '../../../../src/family/extension/osvRecords';
import { isPlainVersion } from '../shared/coordinates';
import { compareVersions } from './versions';

export { isAdvisoryId, MAX_TITLE } from '../../../../src/family/extension/osvRecords';
export type {
  Advisory,
  Assessment,
  Finding,
  Verdict,
} from '../../../../src/family/extension/osvRecords';

/**
 * Maven's OSV records: a package is `groupId:artifactId`, compared as written (Central's paths are
 * case-sensitive), a version is any a request could carry and is ordered as Maven orders it (seen:
 * the ranges are of type `ECOSYSTEM`, with `introduced` `2.0-beta9`), and a record's `versions`
 * list writes a version as it is. OSV's `0` for "from the first version" is a version Maven orders
 * below every other. The rules of reading a record are the family's.
 */
export const { affects, assess, parseAdvisory } = createOsvRecordReader({
  compareVersions,
  eventVersion: (version) => version,
  isVersion: isPlainVersion,
  // A group and an artifact of at most 200 characters each, and the colon.
  maxNameLength: 401,
  name: 'Maven',
  normaliseName: (name) => name,
  spellings: (version) => [version],
});
