import assert from 'node:assert/strict';

import { capProjects, MAX_PROJECTS } from '../extension/projectCap';

const files = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `p${String(index).padStart(4, '0')}`);

describe('capProjects', () => {
  it('reads every file and says nothing at the cap', () => {
    const capped = capProjects(files(MAX_PROJECTS), 'package.json files');

    assert.equal(capped.read.length, MAX_PROJECTS);
    assert.equal(capped.warning, undefined);
  });

  it('reads the first files in the order given, and says so, one past the cap', () => {
    const all = files(MAX_PROJECTS + 1).reverse();
    const capped = capProjects(all, 'composer.json files');

    assert.deepEqual(capped.read, all.slice(0, MAX_PROJECTS));
    assert.equal(
      capped.warning,
      'The workspace has more than 1000 composer.json files; only the first 1000 are read.',
    );
  });
});
