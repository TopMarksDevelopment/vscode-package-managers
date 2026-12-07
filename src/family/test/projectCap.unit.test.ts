import assert from 'node:assert/strict';

import { capProjects, MAX_PROJECTS } from '../extension/projectCap';

const files = (count: number): string[] =>
  Array.from({ length: count }, (_, index) => `p${String(index).padStart(4, '0')}`);
const byName = (file: string): string => file;

describe('capProjects', () => {
  it('reads every file, in path order, and says nothing at the cap', () => {
    const all = files(MAX_PROJECTS);
    const capped = capProjects([...all].reverse(), { kind: 'package.json files', pathOf: byName });

    assert.deepEqual(capped.read, all);
    assert.equal(capped.warning, undefined);
  });

  it('reads the first files by path, whatever the order given, and says so, one past the cap', () => {
    const all = files(MAX_PROJECTS + 1);
    const capped = capProjects([...all].reverse(), {
      kind: 'composer.json files',
      pathOf: byName,
    });

    assert.deepEqual(capped.read, all.slice(0, MAX_PROJECTS));
    assert.equal(
      capped.warning,
      'The workspace has more than 1000 composer.json files; only the first 1000 are read.',
    );
  });

  it('sorts by the path it is given, not by the file', () => {
    const capped = capProjects([{ at: 'b' }, { at: 'a' }], {
      kind: 'files',
      pathOf: (file) => file.at,
    });

    assert.deepEqual(capped.read, [{ at: 'a' }, { at: 'b' }]);
  });

  describe('with noneWhenOver', () => {
    const options = {
      kind: 'Cargo.toml files',
      noneWhenOver: 'a file left out could be a workspace root.',
      pathOf: byName,
    };

    it('reads every file at the cap', () => {
      const capped = capProjects(files(MAX_PROJECTS), options);

      assert.equal(capped.read.length, MAX_PROJECTS);
      assert.equal(capped.warning, undefined);
    });

    it('reads none one past the cap, and says why', () => {
      const capped = capProjects(files(MAX_PROJECTS + 1), options);

      assert.deepEqual(capped.read, []);
      assert.equal(
        capped.warning,
        'The workspace has more than 1000 Cargo.toml files, so none is listed: a file left out could be a workspace root. Open a smaller folder.',
      );
    });
  });
});
