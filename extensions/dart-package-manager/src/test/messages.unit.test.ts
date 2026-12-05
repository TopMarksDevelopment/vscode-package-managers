import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';

describe('messages from the Dart webview', () => {
  it('accepts each message this version handles, as the webview sends it', () => {
    for (const message of [
      { type: 'ready' },
      { available: true, shown: false, type: 'filtersState' },
      { type: 'openFile', uri: 'file:///work/app/pubspec.yaml' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { query: 'http', requestId: 3, skip: 25, type: 'search' },
      { id: 'http', requestId: 4, type: 'loadPackageDetails' },
      { id: 'http', requestId: 4, type: 'loadPackageDetails', version: '1.2.3+1' },
      { id: 'http', projectUris: ['file:///a'], type: 'installPackage', version: '1.2.3' },
      { dev: true, id: 'http', projectUris: [], type: 'installPackage', version: '1.2.3-dev.1' },
      { id: '__proto__', projectUris: ['file:///a'], type: 'uninstallPackage' },
      { ids: ['http', 'path'], lockOnly: true, projectUris: ['file:///a'], type: 'updatePackages' },
      { ids: [], lockOnly: false, projectUris: [], type: 'updatePackages' },
      { held: true, id: 'http', projectUris: ['file:///a'], type: 'setHold' },
      { ids: ['http'], projectUris: ['file:///a'], type: 'consolidatePackages' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('refuses a name or a version pub would refuse, before it can reach an address or a command', () => {
    for (const message of [
      { id: '../etc', requestId: 1, type: 'loadPackageDetails' },
      { id: 'has-dash', requestId: 1, type: 'loadPackageDetails' },
      { id: 'a'.repeat(65), requestId: 1, type: 'loadPackageDetails' },
      { id: 'http', requestId: 1, type: 'loadPackageDetails', version: '^1.0.0' },
      { id: 'http', requestId: 1, type: 'loadPackageDetails', version: '1.0' },
      { id: 'http', projectUris: [], type: 'installPackage', version: '1.0.0 --offline' },
      { id: 'http', projectUris: [], type: 'installPackage', version: "1.0.0'" },
      { ids: ['--major-versions'], lockOnly: false, projectUris: [], type: 'updatePackages' },
      { ids: ['http:{hosted: x}'], projectUris: [], type: 'consolidatePackages' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });

  it('refuses anything else: unknown types and keys, wrong types and oversized values', () => {
    for (const message of [
      null,
      [],
      'ready',
      { type: 'toString' },
      { type: '__proto__' },
      { type: 'ready', extra: 1 },
      { dev: false, id: 'http', projectUris: [], type: 'installPackage', version: '1.0.0' },
      { query: 'x'.repeat(257), requestId: 1, skip: 0, type: 'search' },
      { query: 'x', requestId: -1, skip: 0, type: 'search' },
      { query: 'x', requestId: 1, skip: 10_001, type: 'search' },
      { query: 'x', requestId: 1, skip: 1.5, type: 'search' },
      { type: 'openFile', uri: '' },
      { type: 'openFile', uri: 'x'.repeat(4097) },
      { id: 'http', projectUris: Array(1001).fill('file:///a'), type: 'uninstallPackage' },
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { ids: ['http'], projectUris: [], type: 'updatePackages' },
      { held: 1, id: 'http', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: '--major-versions', projectUris: ['file:///a'], type: 'setHold' },
      { held: true, id: 'http', projectUris: 'file:///a', type: 'setHold' },
      { extra: 1, held: true, id: 'http', projectUris: ['file:///a'], type: 'setHold' },
      { ids: ['http'], lockOnly: 'true', projectUris: [], type: 'updatePackages' },
      { ids: 'http', projectUris: [], type: 'consolidatePackages' },
      { ids: ['http'], projectUris: [], tool: 'flutter', type: 'consolidatePackages' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});
