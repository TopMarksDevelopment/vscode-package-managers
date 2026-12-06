import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';

describe('isWebviewToExtensionMessage', () => {
  it('accepts the messages the view sends, with valid payloads', () => {
    for (const message of [
      { type: 'ready' },
      { available: true, shown: false, type: 'filtersState' },
      { type: 'openFile', uri: 'file:///work/lib/pom.xml' },
      { line: 20, type: 'openFile', uri: 'file:///work/pom.xml' },
      { query: 'com.google.guava:guava', requestId: 1, type: 'search' },
      { query: '', requestId: 0, type: 'search' },
      { id: 'com.google.guava:guava', requestId: 2, type: 'loadPackageDetails' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { id: 'g:a', projectUris: [], type: 'installPackage', version: '1' },
      {
        id: 'g:a',
        projectUris: ['file:///w/pom.xml'],
        type: 'installPackage',
        version: '33.0.0-jre',
      },
      { id: 'g:a', projectUris: ['file:///w/pom.xml'], type: 'uninstallPackage' },
      { ids: ['g:a', 'h:b'], projectUris: ['file:///w/pom.xml'], type: 'updatePackages' },
      { held: true, id: 'g:a', projectUris: ['file:///w/pom.xml'], type: 'setHold' },
      { ids: ['g:a'], projectUris: [], type: 'consolidatePackages' },
      { file: 'user', type: 'openSettings' },
      { file: 'global', type: 'openSettings' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('refuses anything else: unknown types, extra fields, wrong types and sizes', () => {
    for (const message of [
      undefined,
      null,
      'ready',
      [],
      {},
      { type: 'toString' },
      { type: 'constructor' },
      { type: 'ready', extra: 1 },
      { file: '/home/me/.m2/settings.xml', type: 'openSettings' },
      { file: 'user', path: '/etc/passwd', type: 'openSettings' },
      { type: 'openSettings' },
      // A version the editor would refuse, or that could be read as an expression, a range or markup.
      ...['[1.0,2.0)', '${evil}', '1</version>', '', 'x'.repeat(201), '1 2', '../1'].map(
        (version) => ({ id: 'g:a', projectUris: [], type: 'installPackage', version }),
      ),
      { id: 'g:a', projectUris: [], type: 'installPackage' },
      { id: '../..:x', projectUris: [], type: 'installPackage', version: '1' },
      { id: 'g:a', projectUris: 'file:///w/pom.xml', type: 'uninstallPackage' },
      { id: 'g:a', projectUris: [7], type: 'uninstallPackage' },
      { id: 'g:a', projectUris: [''], type: 'uninstallPackage' },
      { ids: ['g:a'], projectUris: Array(1001).fill('u'), type: 'updatePackages' },
      { ids: ['g/a:b'], projectUris: [], type: 'updatePackages' },
      { held: 'yes', id: 'g:a', projectUris: [], type: 'setHold' },
      { held: true, id: 'g/a:b', projectUris: [], type: 'setHold' },
      { extra: 1, held: true, id: 'g:a', projectUris: [], type: 'setHold' },
      { all: true, ids: ['g:a'], projectUris: [], type: 'updatePackages' },
      { ids: 'g:a', projectUris: [], type: 'consolidatePackages' },
      { ids: ['g:a'], projectUris: [], type: 'consolidatePackages', version: '1' },
      { type: 'openFile' },
      { type: 'openFile', uri: '' },
      { type: 'openFile', uri: 'x'.repeat(4097) },
      { type: 'openFile', uri: 7 },
      { line: 0, type: 'openFile', uri: 'file:///a' },
      { line: 1.5, type: 'openFile', uri: 'file:///a' },
      { line: '3', type: 'openFile', uri: 'file:///a' },
      { line: 20_000_000, type: 'openFile', uri: 'file:///a' },
      { available: 'yes', shown: false, type: 'filtersState' },
      { query: 'x'.repeat(257), requestId: 1, type: 'search' },
      { query: 'a:b', requestId: -1, type: 'search' },
      { query: 'a:b', requestId: 1.5, type: 'search' },
      { query: 7, requestId: 1, type: 'search' },
      { query: 'a:b', requestId: 1, skip: 0, type: 'search' },
      { requestId: 1, type: 'loadPackageDetails' },
      // An id that could become part of a request path is never accepted.
      ...[
        '../..:x',
        'a.b:../x',
        'a.b:x/y',
        'a.b:x?y=1',
        'a.b:x#y',
        'a.b:x:1.0',
        'a.b',
        ':x',
        'a.b:',
        '${env.SECRET}:x',
        'a.b:x\r\nHost: evil.example',
        `${'a'.repeat(201)}:x`,
      ].map((id) => ({ id, requestId: 1, type: 'loadPackageDetails' })),
      { id: 'a.b:x', requestId: 1, type: 'loadPackageDetails', version: '1.0' },
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { includePrerelease: true, type: 'setIncludePrerelease', extra: 1 },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});
