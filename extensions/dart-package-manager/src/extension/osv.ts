import type { HttpClient } from '../../../../src/family/extension/http';
import { OsvClient } from '../../../../src/family/extension/osvClient';
import { parseAdvisory } from './advisories';

export { OSV_BATCH_SIZE } from '../../../../src/family/extension/osvClient';
export type { OsvAnswer, OsvQuery } from '../../../../src/family/extension/osvClient';

/**
 * OSV, asked about a package of pub.dev by its name and a version, and by nothing else. Which
 * packages may be asked about is decided before they reach it (`packageChecks.ts`).
 */
export class Osv extends OsvClient {
  public constructor(http: HttpClient, options: { readonly base?: string } = {}) {
    super(http, { ecosystem: 'Pub', packages: 'packages', parseAdvisory }, options);
  }
}
