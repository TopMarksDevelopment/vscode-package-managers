import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';

describe('isWebviewToExtensionMessage', () => {
  it('accepts the messages the view sends, with valid payloads', () => {
    const valid: unknown[] = [
      { type: 'ready' },
      { type: 'openFile', uri: 'file:///work/app/pyproject.toml' },
      { find: 'Alpha_Pkg', type: 'openFile', uri: 'file:///work/app/requirements.txt' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { available: true, shown: false, type: 'filtersState' },
      { query: 'requests', requestId: 3, skip: 0, type: 'search' },
      { query: '', requestId: 0, skip: 0, type: 'search' },
      { id: 'requests', requestId: 1, type: 'loadPackageDetails' },
      { id: 'zope.interface', requestId: 1, type: 'loadPackageDetails', version: '6.0' },
      { id: 'a', requestId: 1, type: 'loadPackageDetails', version: '1!2.0rc1.post3.dev4+local.5' },
      { id: 'requests', projectUris: ['file:///a'], type: 'installPackage', version: '2.31.0' },
      {
        id: 'requests',
        projectUris: ['file:///a'],
        section: { kind: 'group', name: 'dev' },
        type: 'installPackage',
        version: '2.31.0',
      },
      {
        id: 'requests',
        projectUris: [],
        section: { kind: 'optional', name: 'speed-ups' },
        type: 'installPackage',
        version: '2.31.0',
      },
      { id: 'requests', projectUris: [], type: 'uninstallPackage' },
      {
        ids: ['requests', 'a-b'],
        lockOnly: true,
        projectUris: ['file:///a'],
        type: 'updatePackages',
      },
      { ids: ['requests'], projectUris: ['file:///a'], type: 'consolidatePackages' },
      { held: true, id: 'requests', projectUris: ['file:///a'], type: 'setHold' },
      { held: false, id: 'Foo_Bar', projectUris: ['file:///a'], type: 'setHold' },
      { projectUris: ['file:///a'], type: 'createLockfile' },
      { tool: 'pip', type: 'openUserConfig' },
      { tool: 'uv', type: 'openUserConfig' },
    ];

    for (const message of valid) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('refuses anything else: other types, bad names, versions, sections and sizes, extra fields', () => {
    const long = 'a'.repeat(5000);
    const invalid: unknown[] = [
      null,
      [],
      'ready',
      {},
      { type: 'unknown' },
      { type: '__proto__' },
      { type: 'constructor' },
      { type: 'toString' },
      { extra: 1, type: 'ready' },
      { type: 'openFile' },
      { type: 'openFile', uri: '' },
      { type: 'openFile', uri: long },
      { path: '/etc/passwd', type: 'openFile', uri: 'file:///a' },
      { find: '../etc', type: 'openFile', uri: 'file:///a' },
      { line: 3, type: 'openFile', uri: 'file:///a' },
      { type: 'openUserConfig' },
      { tool: 'poetry', type: 'openUserConfig' },
      { path: '/home/me/.config/pip/pip.conf', tool: 'pip', type: 'openUserConfig' },
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { query: long, requestId: 1, skip: 0, type: 'search' },
      { query: 'a', requestId: -1, skip: 0, type: 'search' },
      { query: 'a', requestId: 1, skip: 1.5, type: 'search' },
      { query: 'a', requestId: 1, skip: 100_000, type: 'search' },
      { id: '../etc', requestId: 1, type: 'loadPackageDetails' },
      { id: 'a/b', requestId: 1, type: 'loadPackageDetails' },
      { id: '-r', requestId: 1, type: 'loadPackageDetails' },
      { id: '--index-url=https://evil.example.test', requestId: 1, type: 'loadPackageDetails' },
      { id: 'a b', requestId: 1, type: 'loadPackageDetails' },
      { id: 'a', requestId: 1, type: 'loadPackageDetails', version: 'latest' },
      { id: 'a', requestId: 1, type: 'loadPackageDetails', version: 'v1.0' },
      { id: 'a', requestId: 1, type: 'loadPackageDetails', version: '1.0 --pre' },
      { id: 'a', requestId: 1, type: 'loadPackageDetails', version: '>=1.0' },
      { id: 'a', projectUris: ['file:///a'], type: 'installPackage' },
      { id: 'a', projectUris: ['file:///a'], type: 'installPackage', version: '-1' },
      {
        id: 'a',
        projectUris: ['file:///a'],
        type: 'installPackage',
        version: '1.0\n--index-url=x',
      },
      { id: 'a', projectUris: 'file:///a', type: 'installPackage', version: '1.0' },
      { id: 'a', projectUris: [7], type: 'installPackage', version: '1.0' },
      { command: 'uv', id: 'a', projectUris: [], type: 'installPackage', version: '1.0' },
      { id: 'a', projectUris: [], section: 'dev', type: 'installPackage', version: '1.0' },
      {
        id: 'a',
        projectUris: [],
        section: { kind: 'runtime' },
        type: 'installPackage',
        version: '1.0',
      },
      {
        id: 'a',
        projectUris: [],
        section: { kind: 'group', name: '--frozen' },
        type: 'installPackage',
        version: '1.0',
      },
      {
        id: 'a',
        projectUris: [],
        section: { kind: 'group', name: 'a b' },
        type: 'installPackage',
        version: '1.0',
      },
      {
        id: 'a',
        projectUris: [],
        section: { kind: 'group', name: 'dev', table: 'x' },
        type: 'installPackage',
        version: '1.0',
      },
      { id: 'a', projectUris: [], section: [], type: 'installPackage', version: '1.0' },
      { ids: ['a'], projectUris: ['file:///a'], type: 'updatePackages' },
      { ids: ['a'], lockOnly: 'no', projectUris: ['file:///a'], type: 'updatePackages' },
      { held: 'yes', id: 'a', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: '..', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: 'a', projectUris: 'file:///a', type: 'setHold' },
      { extra: 1, held: true, id: 'a', projectUris: ['file:///a'], type: 'setHold' },
      { ids: ['a', '..'], lockOnly: true, projectUris: [], type: 'updatePackages' },
      {
        ids: Array.from({ length: 1001 }, () => 'a'),
        lockOnly: true,
        projectUris: [],
        type: 'updatePackages',
      },
      {
        ids: ['a'],
        projectUris: Array.from({ length: 1001 }, () => 'file:///a'),
        type: 'consolidatePackages',
      },
      { projectUris: ['file:///a'], tool: 'uv', type: 'createLockfile' },
    ];

    for (const message of invalid) {
      assert.equal(
        isWebviewToExtensionMessage(message),
        false,
        JSON.stringify(message)?.slice(0, 120),
      );
    }
  });
});
