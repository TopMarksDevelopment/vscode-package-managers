import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';

describe('isWebviewToExtensionMessage', () => {
  it('accepts the messages this version handles, with valid payloads', () => {
    const valid: unknown[] = [
      { type: 'ready' },
      { type: 'openFile', uri: 'file:///work/app/go.mod' },
      { module: 'example.test/alpha', type: 'openFile', uri: 'file:///work/app/go.mod' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { available: true, shown: false, type: 'filtersState' },
      { query: 'example.test/alpha', requestId: 3, skip: 0, type: 'search' },
      { query: '', requestId: 0, skip: 0, type: 'search' },
      { id: 'example.test/alpha', requestId: 1, type: 'loadPackageDetails' },
      {
        id: 'example.test/alpha',
        projectUris: ['file:///work/app/go.mod'],
        type: 'installPackage',
        version: 'v1.0.0+incompatible',
      },
      { id: 'myapp/lib', projectUris: [], type: 'uninstallPackage' },
      {
        ids: ['example.test/alpha', 'myapp/lib'],
        projectUris: ['file:///a'],
        type: 'updatePackages',
      },
      {
        all: true,
        ids: ['example.test/alpha'],
        projectUris: ['file:///a'],
        type: 'updatePackages',
      },
      { ids: ['example.test/alpha'], projectUris: ['file:///a'], type: 'consolidatePackages' },
      { held: true, id: 'example.test/alpha', projectUris: ['file:///a'], type: 'setHold' },
      { projectUris: ['file:///a'], type: 'createLockfile' },
      { type: 'openUserConfig' },
      { id: 'myapp/lib', requestId: 1, type: 'loadPackageDetails', version: 'v1.0.0-rc.1' },
      {
        id: 'example.test/Cap',
        requestId: 1,
        type: 'loadPackageDetails',
        version: 'v0.0.0-20240102030405-abcdef123456',
      },
    ];

    for (const message of valid) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('refuses anything else: other types, changes, bad paths, versions and sizes, extra fields', () => {
    const invalid: unknown[] = [
      null,
      [],
      'ready',
      {},
      { type: 'unknown' },
      { type: '__proto__' },
      { type: 'constructor' },
      { type: 'toString' },
      // A change from a compromised webview is refused here, before the host looks at a project.
      { id: 'example.test/alpha', projectUris: ['file:///a'], type: 'installPackage' },
      {
        id: 'example.test/alpha',
        projectUris: ['file:///a'],
        type: 'installPackage',
        version: 'latest',
      },
      {
        id: 'example.test/alpha',
        projectUris: ['file:///a'],
        type: 'installPackage',
        version: '-u',
      },
      { id: '--exec=x', projectUris: ['file:///a'], type: 'installPackage', version: 'v1.0.0' },
      { id: 'example.test/a@v1', projectUris: [], type: 'uninstallPackage', version: 'v1.0.0' },
      { id: 'example.test/alpha', projectUris: 'file:///a', type: 'uninstallPackage' },
      { id: 'example.test/alpha', projectUris: [7], type: 'uninstallPackage' },
      { id: 'example.test/alpha', projectUris: [''], type: 'uninstallPackage' },
      { id: 'example.test/alpha', projectUris: ['x'.repeat(4097)], type: 'uninstallPackage' },
      {
        id: 'example.test/alpha',
        projectUris: Array.from({ length: 1001 }, () => 'file:///a'),
        type: 'uninstallPackage',
      },
      { ids: ['example.test/alpha', '../x'], projectUris: [], type: 'updatePackages' },
      { ids: 'example.test/alpha', projectUris: [], type: 'updatePackages' },
      { held: 'no', id: 'example.test/alpha', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: '../x', projectUris: ['file:///a'], type: 'setHold' },
      { extra: 1, held: true, id: 'example.test/alpha', projectUris: [], type: 'setHold' },
      { ids: ['example.test/alpha'], projectUris: [], type: 'updatePackages', lockOnly: true },
      { all: 'yes', ids: ['example.test/alpha'], projectUris: [], type: 'updatePackages' },
      { all: 1, ids: ['example.test/alpha'], projectUris: [], type: 'updatePackages' },
      {
        ids: Array.from({ length: 1001 }, () => 'example.test/a'),
        projectUris: [],
        type: 'consolidatePackages',
      },
      { projectUris: ['file:///a'], type: 'createLockfile', command: 'go mod tidy' },
      { type: 'createLockfile' },
      { path: '/home/me/.netrc', type: 'openUserConfig' },
      { type: 'openUserConfig', uri: 'file:///x' },
      { query: 'x', requestId: -1, skip: 0, type: 'search' },
      { query: 'x', requestId: 1.5, skip: 0, type: 'search' },
      { query: 'x', requestId: 1, skip: 10_001, type: 'search' },
      { query: 'x'.repeat(257), requestId: 1, skip: 0, type: 'search' },
      { query: 7, requestId: 1, skip: 0, type: 'search' },
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { available: 1, shown: false, type: 'filtersState' },
      { type: 'openFile', uri: '' },
      { type: 'openFile', uri: 'x'.repeat(4097) },
      { type: 'openFile' },
      { module: '../x', type: 'openFile', uri: 'file:///a' },
      { module: '-x.test/y', type: 'openFile', uri: 'file:///a' },
      { id: '../config', requestId: 1, type: 'loadPackageDetails' },
      { id: 'example.test/a b', requestId: 1, type: 'loadPackageDetails' },
      { id: 'example.test/a@v1.0.0', requestId: 1, type: 'loadPackageDetails' },
      { id: '--flag', requestId: 1, type: 'loadPackageDetails' },
      { id: 'https://example.test/x', requestId: 1, type: 'loadPackageDetails' },
      { id: 'example.test/alpha', requestId: 1, type: 'loadPackageDetails', version: 'latest' },
      { id: 'example.test/alpha', requestId: 1, type: 'loadPackageDetails', version: '-v1.0.0' },
      { id: 'example.test/alpha', requestId: 1, type: 'loadPackageDetails', version: 'v1' },
      { id: 'example.test/alpha', type: 'loadPackageDetails' },
      { id: 'example.test/alpha', path: '/etc/passwd', requestId: 1, type: 'loadPackageDetails' },
      { type: 'ready', uri: 'file:///x' },
    ];

    for (const message of invalid) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});
