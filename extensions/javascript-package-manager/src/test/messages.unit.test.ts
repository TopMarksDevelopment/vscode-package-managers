import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';

describe('isWebviewToExtensionMessage', () => {
  it('accepts known messages with valid payloads', () => {
    const valid: unknown[] = [
      { type: 'ready' },
      { type: 'openSettings' },
      { type: 'openFile', uri: 'file:///app/package.json' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { available: true, shown: false, type: 'filtersState' },
      { query: 'react', requestId: 3, skip: 20, type: 'search' },
      { query: '', requestId: 0, skip: 0, type: 'search' },
      { id: 'lodash', requestId: 1, type: 'loadPackageDetails' },
      { id: '@types/node', requestId: 1, type: 'loadPackageDetails', version: '22.0.0-beta.1' },
      { id: 'lodash', requestId: 1, type: 'loadPackageDetails', version: 'latest' },
      {
        id: 'lodash',
        projectUris: ['file:///app/package.json'],
        type: 'installPackage',
        version: '4.17.21',
      },
      { id: 'lodash', projectUris: ['file:///app/package.json'], type: 'uninstallPackage' },
      {
        ids: ['lodash', 'react'],
        projectUris: ['file:///app/package.json'],
        type: 'updatePackages',
      },
      { ids: ['lodash'], projectUris: ['file:///app/package.json'], type: 'consolidatePackages' },
      { held: true, id: 'lodash', projectUris: ['file:///app/package.json'], type: 'setHold' },
    ];

    for (const message of valid) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('accepts an install into the development or optional section, and nothing else as a section', () => {
    const install = (overrides: Record<string, unknown>): unknown => ({
      id: 'lodash',
      projectUris: ['file:///app/package.json'],
      type: 'installPackage',
      version: '4.17.21',
      ...overrides,
    });

    for (const kind of ['development', 'optional']) {
      assert.equal(isWebviewToExtensionMessage(install({ kind })), true, kind);
    }

    for (const kind of ['runtime', 'peer', '--save-dev', 'dev', '', 1, null, {}]) {
      assert.equal(isWebviewToExtensionMessage(install({ kind })), false, JSON.stringify(kind));
    }
  });

  it('rejects malformed messages', () => {
    const invalid: unknown[] = [
      null,
      [],
      'ready',
      {},
      { type: 'unknown' },
      { type: 'constructor' },
      { query: 'x', requestId: -1, skip: 0, type: 'search' },
      { query: 'x', requestId: 1, skip: 10_001, type: 'search' },
      { query: 'x'.repeat(257), requestId: 1, skip: 0, type: 'search' },
      { ids: [], projectUris: ['file:///a'], type: 'updatePackages' },
      { ids: 'lodash', projectUris: ['file:///a'], type: 'updatePackages' },
      // A bulk change always names the projects it was shown, so one without them is refused.
      { ids: ['lodash'], type: 'updatePackages' },
      { ids: ['lodash'], projectUris: [], type: 'updatePackages' },
      { ids: ['lodash'], projectUris: [42], type: 'updatePackages' },
      { ids: ['lodash'], projectUris: ['x'.repeat(4097)], type: 'updatePackages' },
      { ids: ['lodash'], type: 'consolidatePackages' },
      { ids: ['lodash'], projectUris: 'file:///a', type: 'consolidatePackages' },
      { held: 'yes', id: 'lodash', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: '$(calc)', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: 'lodash', projectUris: [], type: 'setHold' },
      { extra: 1, held: true, id: 'lodash', projectUris: ['file:///a'], type: 'setHold' },
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { available: 1, shown: false, type: 'filtersState' },
      { available: true, type: 'filtersState' },
      { projectUris: [], id: 'lodash', type: 'uninstallPackage' },
    ];

    for (const message of invalid) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });

  it('rejects package names and versions that could become command arguments', () => {
    const hostile: unknown[] = [
      { id: '--registry=https://evil.test', requestId: 1, type: 'loadPackageDetails' },
      { id: 'Lodash', requestId: 1, type: 'loadPackageDetails' },
      { id: 'a b', requestId: 1, type: 'loadPackageDetails' },
      { id: 'lodash', requestId: 1, type: 'loadPackageDetails', version: '--force' },
      { id: 'lodash', projectUris: ['file:///a'], type: 'installPackage', version: '1.0.0;calc' },
      { ids: ['lodash', '$(calc)'], projectUris: ['file:///a'], type: 'updatePackages' },
    ];

    for (const message of hostile) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});
