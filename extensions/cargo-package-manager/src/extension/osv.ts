import type { HttpClient } from '../../../../src/family/extension/http';
import { OsvClient } from '../../../../src/family/extension/osvClient';
import { parseAdvisory } from './advisories';

export { OSV_BATCH_SIZE } from '../../../../src/family/extension/osvClient';
export type { OsvAnswer, OsvQuery } from '../../../../src/family/extension/osvClient';

/** OSV, asked about crates.io's crates by name and version, and by nothing else. */
export class Osv extends OsvClient {
  public constructor(http: HttpClient, options: { readonly base?: string } = {}) {
    super(http, { ecosystem: 'crates.io', packages: 'crates', parseAdvisory }, options);
  }
}
