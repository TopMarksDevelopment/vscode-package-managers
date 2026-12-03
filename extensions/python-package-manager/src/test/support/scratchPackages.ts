import type { ScratchPackage } from './scratchIndex';

/**
 * The packages of the scratch index that the fixture locks were written against, and that the tests
 * which run uv or Poetry resolve from. `beta-pkg` 0.2.0 needs a newer `alpha`, so raising one moves
 * the other; `delta` 1.5.0 is yanked; `alpha` 3.0.0 needs a Python nobody has; `forked` has a version
 * for each side of a Python marker.
 */
export const SCRATCH_PACKAGES: readonly ScratchPackage[] = [
  { name: 'alpha', version: '1.0.0' },
  { name: 'alpha', version: '1.1.0' },
  { name: 'alpha', version: '1.2.0' },
  { name: 'alpha', version: '2.0.0' },
  { name: 'alpha', version: '2.1.0rc1' },
  { name: 'alpha', requiresPython: '>=3.99', version: '3.0.0' },
  { name: 'beta-pkg', version: '0.1.0' },
  { name: 'beta-pkg', requires: ['alpha>=1.2'], version: '0.2.0' },
  { name: 'delta', version: '1.0.0' },
  { name: 'delta', version: '1.5.0', yanked: 'broken' },
  { name: 'forked', version: '1.0.0' },
  { name: 'wheelfile', version: '1.0.0' },
  { name: 'forked', requiresPython: '>=3.11', version: '2.0.0' },
];
