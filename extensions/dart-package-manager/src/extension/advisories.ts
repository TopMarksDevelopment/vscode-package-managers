import { createOsvRecordReader } from '../../../../src/family/extension/osvRecords';
import { MAX_NAME_LENGTH } from '../shared/names';
import { compareVersionText, isVersion } from './versions';

export { isAdvisoryId, MAX_TITLE } from '../../../../src/family/extension/osvRecords';
export type {
  Advisory,
  Assessment,
  Finding,
  Verdict,
} from '../../../../src/family/extension/osvRecords';

/**
 * The lowest version pub_semver has: a pre-release of 0.0.0. OSV writes "from the first version" as
 * `0`, which is not a pub version, and `0.0.0` itself would put `0.0.0-0` before the start.
 */
const FIRST_VERSION = '0.0.0-0';

/**
 * Pub's OSV records. Names are compared as written (pub's are case-sensitive), versions are
 * pub_semver's, build metadata included, and `0` is the lowest version there is. A record's
 * `versions` list names every affected version as published, `+` builds too, so a listed version is
 * affected whatever the ranges say; the rules of reading a record are the family's.
 */
export const { affects, assess, parseAdvisory } = createOsvRecordReader({
  compareVersions: compareVersionText,
  eventVersion: (version) => (version === '0' ? FIRST_VERSION : version),
  isVersion,
  maxNameLength: MAX_NAME_LENGTH,
  name: 'Pub',
  normaliseName: (name) => name,
  spellings: (version) => [version],
});
