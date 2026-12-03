import type { HttpClient } from '../../../../src/family/extension/http';
import { OsvClient } from '../../../../src/family/extension/osvClient';
import { parseAdvisory } from './advisories';

export { OSV_BATCH_SIZE } from '../../../../src/family/extension/osvClient';
export type { OsvAnswer, OsvQuery } from '../../../../src/family/extension/osvClient';

/**
 * The version as OSV's Go records spell it: without the `v` (`0.3.7` for `v0.3.7`). Seen on
 * 2026-11-03: a captured `querybatch` (`test/fixtures/osv`) answered the same ids for `0.3.7` and for
 * `v0.3.7`, so OSV understands either, and a record's own events are written without the `v`. It is
 * one function so that a change of spelling changes one line.
 */
export function osvVersion(version: string): string {
  return version.startsWith('v') ? version.slice(1) : version;
}

/** OSV, asked about a module by its path and version, and by nothing else. */
export class Osv extends OsvClient {
  public constructor(http: HttpClient, options: { readonly base?: string } = {}) {
    super(
      http,
      { ecosystem: 'Go', packages: 'modules', parseAdvisory, questionVersion: osvVersion },
      options,
    );
  }
}
