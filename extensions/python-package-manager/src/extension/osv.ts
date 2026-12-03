import type { HttpClient } from '../../../../src/family/extension/http';
import { OsvClient } from '../../../../src/family/extension/osvClient';
import { parseAdvisory } from './advisories';

export { OSV_BATCH_SIZE } from '../../../../src/family/extension/osvClient';
export type { OsvAnswer, OsvQuery } from '../../../../src/family/extension/osvClient';

/** OSV, asked about a package by its normalised name and a version, and by nothing else. */
export class Osv extends OsvClient {
  public constructor(http: HttpClient, options: { readonly base?: string } = {}) {
    super(http, { ecosystem: 'PyPI', packages: 'packages', parseAdvisory }, options);
  }
}
