import type { HttpClient } from '../../../../src/family/extension/http';
import { OsvClient } from '../../../../src/family/extension/osvClient';
import { parseAdvisory } from './advisories';

export { OSV_BATCH_SIZE } from '../../../../src/family/extension/osvClient';
export type { OsvAnswer, OsvQuery } from '../../../../src/family/extension/osvClient';

/**
 * OSV, asked about an artifact by `groupId:artifactId` and version, and by nothing else. A version
 * is sent as the POM writes it: OSV's Maven records spell versions the way Maven does.
 */
export class Osv extends OsvClient {
  public constructor(http: HttpClient, options: { readonly base?: string } = {}) {
    super(http, { ecosystem: 'Maven', packages: 'artifacts', parseAdvisory }, options);
  }
}
