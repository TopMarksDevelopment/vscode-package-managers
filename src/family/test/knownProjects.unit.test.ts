import assert from 'node:assert/strict';

import { knownProjects, STALE_PROJECT } from '../extension/knownProjects';

describe('knownProjects', () => {
  const projects = [
    { name: 'web', uri: 'file:///web/package.json' },
    { name: 'api', uri: 'file:///api/package.json' },
    { name: 'tools', uri: 'file:///tools/package.json' },
  ];

  function ask(uris: readonly string[]): { errors: string[]; found: string[] | undefined } {
    const errors: string[] = [];
    const found = knownProjects(projects, uris, (message) => errors.push(message))?.map(
      (project) => project.name,
    );
    return { errors, found };
  }

  it('gives the named projects, in discovery order, once each', () => {
    assert.deepEqual(
      ask(['file:///tools/package.json', 'file:///web/package.json', 'file:///web/package.json']),
      { errors: [], found: ['web', 'tools'] },
    );
  });

  it('refuses the whole change when one URI is not a discovered project', () => {
    assert.deepEqual(ask(['file:///web/package.json', 'file:///gone/package.json']), {
      errors: [STALE_PROJECT],
      found: undefined,
    });
  });

  it('never matches a URI loosely', () => {
    for (const uri of ['FILE:///web/package.json', 'file:///web/package.json/', 'file:///web']) {
      assert.deepEqual(ask([uri]), { errors: [STALE_PROJECT], found: undefined }, uri);
    }
  });
});
