import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';

describe('isWebviewToExtensionMessage', () => {
  it('accepts the messages the view sends, with valid payloads', () => {
    const valid: unknown[] = [
      { type: 'ready' },
      { type: 'openUserConfig' },
      { type: 'openFile', uri: 'file:///work/app/Cargo.toml' },
      { find: 'serde', type: 'openFile', uri: 'file:///work/Cargo.toml' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { available: true, shown: false, type: 'filtersState' },
      { query: 'serde', requestId: 3, skip: 20, type: 'search' },
      { query: '', requestId: 0, skip: 0, type: 'search' },
      { id: 'serde', requestId: 1, type: 'loadPackageDetails' },
      { id: 'serde_json', requestId: 1, type: 'loadPackageDetails', version: '1.0.0-rc.1' },
      { id: 'serde', projectUris: ['file:///a'], type: 'installPackage', version: '1.0.0' },
      {
        id: 'cc',
        kind: 'build',
        projectUris: ['file:///a', 'file:///b'],
        type: 'installPackage',
        version: '1.0.0-rc.1',
      },
      {
        id: 'rand',
        kind: 'development',
        projectUris: [],
        type: 'installPackage',
        version: '0.8.5',
      },
      { id: 'serde', projectUris: ['file:///a'], type: 'uninstallPackage' },
      { projectUris: ['file:///a'], type: 'createLockfile' },
      { ids: ['serde'], projectUris: ['file:///a'], type: 'consolidatePackages' },
      { ids: ['serde', 'log'], lockOnly: true, projectUris: ['file:///a'], type: 'updatePackages' },
      { ids: ['serde'], lockOnly: false, projectUris: ['file:///a'], type: 'updatePackages' },
      { held: true, id: 'serde', projectUris: ['file:///a'], type: 'setHold' },
      { held: false, id: 'serde_json', projectUris: ['file:///a', 'file:///b'], type: 'setHold' },
      {
        index: 'https://x.test/',
        name: 'corp',
        rootUri: 'file:///a/Cargo.toml',
        type: 'addRegistry',
      },
      { index: 'not checked here', name: '_r-1', rootUri: 'file:///a', type: 'addRegistry' },
      { key: 'registry:corp:.cargo/config.toml', type: 'removeRegistry' },
    ];

    for (const message of valid) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('refuses anything else: other types, changes, bad names, versions and sizes, extra fields', () => {
    const invalid: unknown[] = [
      null,
      [],
      'ready',
      {},
      { type: 'unknown' },
      { type: '__proto__' },
      { type: 'constructor' },
      { type: 'toString' },
      // What becomes an argument to Cargo is checked here first, and again where it is built.
      {
        id: '--git=https://x',
        projectUris: ['file:///a'],
        type: 'installPackage',
        version: '1.0.0',
      },
      { id: 'serde', projectUris: ['file:///a'], type: 'installPackage', version: '^1.0' },
      { id: 'serde', projectUris: ['file:///a'], type: 'installPackage', version: '1.0.0 --git x' },
      { id: 'serde', projectUris: ['file:///a'], type: 'installPackage' },
      { id: 'serde', kind: 'runtime', projectUris: [], type: 'installPackage', version: '1.0.0' },
      { id: 'serde', kind: 'workspace', projectUris: [], type: 'installPackage', version: '1.0.0' },
      {
        id: 'serde',
        projectUris: ['file:///a'],
        target: 'x',
        type: 'installPackage',
        version: '1.0.0',
      },
      { id: 'serde', projectUris: 'file:///a', type: 'installPackage', version: '1.0.0' },
      { id: 'serde', projectUris: [''], type: 'installPackage', version: '1.0.0' },
      { id: 'serde', projectUris: Array(1001).fill('file:///a'), type: 'uninstallPackage' },
      { id: '../x', projectUris: [], type: 'uninstallPackage' },
      { id: 'serde', projectUris: [], type: 'uninstallPackage', key: 'x' },
      { ids: ['serde', '-p'], lockOnly: true, projectUris: [], type: 'updatePackages' },
      { ids: ['serde'], projectUris: [], type: 'updatePackages' },
      // A registry's name becomes a TOML key and an environment variable's name: Cargo's rule only.
      { index: 'https://x.test/', name: 'crates-io', rootUri: 'file:///a', type: 'addRegistry' },
      { index: 'https://x.test/', name: '1corp', rootUri: 'file:///a', type: 'addRegistry' },
      { index: 'https://x.test/', name: 'a.b', rootUri: 'file:///a', type: 'addRegistry' },
      { index: 'https://x.test/', name: 'a"]\n[x', rootUri: 'file:///a', type: 'addRegistry' },
      { index: 'https://x.test/', name: '__proto__', rootUri: '', type: 'addRegistry' },
      { index: '', name: 'corp', rootUri: 'file:///a', type: 'addRegistry' },
      { index: 'x'.repeat(2049), name: 'corp', rootUri: 'file:///a', type: 'addRegistry' },
      { index: 1, name: 'corp', rootUri: 'file:///a', type: 'addRegistry' },
      { index: 'https://x.test/', name: 'corp', type: 'addRegistry' },
      {
        file: '/home/user/.cargo/config.toml',
        index: 'https://x.test/',
        name: 'corp',
        rootUri: 'file:///a',
        type: 'addRegistry',
      },
      { key: '', type: 'removeRegistry' },
      { key: 'x'.repeat(513), type: 'removeRegistry' },
      { key: 'k', type: 'removeRegistry', uri: 'file:///home/user/.cargo/config.toml' },
      { ids: ['serde'], lockOnly: 'yes', projectUris: [], type: 'updatePackages' },
      // A hold names a crate and the projects shown, and nothing else.
      { held: 'yes', id: 'serde', projectUris: ['file:///a'], type: 'setHold' },
      { id: 'serde', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: '--git=x', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: 'serde', projectUris: 'file:///a', type: 'setHold' },
      { held: true, id: 'serde', projectUris: [7], type: 'setHold' },
      { extra: 1, held: true, id: 'serde', projectUris: ['file:///a'], type: 'setHold' },
      { ids: Array(1001).fill('serde'), lockOnly: true, projectUris: [], type: 'updatePackages' },
      { projectUris: 'file:///a', type: 'createLockfile' },
      { path: '/home/x/.cargo/credentials.toml', type: 'openUserConfig' },
      { file: 'credentials', type: 'openUserConfig' },
      { ids: ['-p'], projectUris: [], type: 'consolidatePackages' },
      { ids: ['serde'], lockOnly: true, projectUris: [], type: 'consolidatePackages' },
      { ids: Array(1001).fill('serde'), projectUris: [], type: 'consolidatePackages' },
      { projectUris: [], type: 'consolidatePackages' },
      { projectUris: [''], type: 'createLockfile' },
      { projectUris: Array(1001).fill('file:///a'), type: 'createLockfile' },
      { path: '/etc', projectUris: [], type: 'createLockfile' },
      { type: 'createLockfile' },
      { query: 'x', requestId: -1, skip: 0, type: 'search' },
      { query: 'x', requestId: 1.5, skip: 0, type: 'search' },
      { query: 'x', requestId: 1, skip: 10_001, type: 'search' },
      { query: 'x'.repeat(257), requestId: 1, skip: 0, type: 'search' },
      { query: 7, requestId: 1, skip: 0, type: 'search' },
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { available: 1, shown: false, type: 'filtersState' },
      { type: 'openFile', uri: '' },
      { find: '--git', type: 'openFile', uri: 'file:///work/Cargo.toml' },
      { find: '', type: 'openFile', uri: 'file:///work/Cargo.toml' },
      { find: 'a\nb', type: 'openFile', uri: 'file:///work/Cargo.toml' },
      { find: 7, type: 'openFile', uri: 'file:///work/Cargo.toml' },
      { line: 3, type: 'openFile', uri: 'file:///work/Cargo.toml' },
      { type: 'openFile', uri: 'x'.repeat(4097) },
      { type: 'openFile' },
      { id: '../config.json', requestId: 1, type: 'loadPackageDetails' },
      { id: 'a/b', requestId: 1, type: 'loadPackageDetails' },
      { id: '__proto__', requestId: 1, type: 'loadPackageDetails' },
      { id: 'serde', requestId: 1, type: 'loadPackageDetails', version: '^1.0' },
      { id: 'serde', requestId: 1, type: 'loadPackageDetails', version: '-1.0.0' },
      { id: 'serde', type: 'loadPackageDetails' },
      { id: 'serde', path: '/etc/passwd', requestId: 1, type: 'loadPackageDetails' },
      { type: 'ready', uri: 'file:///x' },
    ];

    for (const message of invalid) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});
