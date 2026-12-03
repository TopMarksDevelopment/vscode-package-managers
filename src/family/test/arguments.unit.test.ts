import assert from 'node:assert/strict';

import { readsAsOption } from '../extension/arguments';

describe('readsAsOption', () => {
  it('flags a value a command line parser would take for an option', () => {
    for (const value of ['-x', '--configfile', '--name=x', '-', '--', '-h']) {
      assert.equal(readsAsOption(value, 'linux'), true, value);
      assert.equal(readsAsOption(value, 'win32'), true, value);
    }
  });

  it('flags a slash option only where the platform reads one', () => {
    assert.equal(readsAsOption('/?', 'win32'), true);
    assert.equal(readsAsOption('/help', 'win32'), true);
    assert.equal(readsAsOption('/home/feeds/local', 'linux'), false);
    assert.equal(readsAsOption('/home/feeds/local', 'darwin'), false);
  });

  it('does not flag a name, an address or a path that merely holds a hyphen', () => {
    for (const value of [
      'nuget.org',
      'my-feed',
      'https://api.nuget.org/v3/index.json',
      'C:\\feeds\\local',
      '\\\\server\\share\\feed',
      './packages',
      '../packages',
    ]) {
      assert.equal(readsAsOption(value, 'win32'), false, value);
      assert.equal(readsAsOption(value, 'linux'), false, value);
    }
  });

  it('flags a value that starts with white space and then a hyphen, which a caller may have not trimmed', () => {
    assert.equal(readsAsOption('  --configfile', 'linux'), true);
    assert.equal(readsAsOption('\t-x', 'linux'), true);
  });
});
