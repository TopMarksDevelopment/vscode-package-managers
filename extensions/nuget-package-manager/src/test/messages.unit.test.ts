import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';

describe('isWebviewToExtensionMessage', () => {
  it('accepts known messages with valid payloads', () => {
    const valid: unknown[] = [
      { type: 'addSource' },
      { type: 'openSettings' },
      { type: 'ready' },
      {
        enabled: false,
        name: 'nuget.org',
        type: 'setSourceEnabled',
        workspaceFolderUri: 'file:///sample',
      },
      { name: 'nuget.org', type: 'removeSource', workspaceFolderUri: 'file:///sample' },
      { name: 'nuget.org', type: 'openSourceConfig', workspaceFolderUri: 'file:///sample' },
      { type: 'openFile', uri: 'file:///sample/App.csproj' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { available: true, shown: false, type: 'filtersState' },
      { query: 'serilog', requestId: 3, skip: 20, type: 'search' },
      {
        feedKey: 'https://api.nuget.org/v3/index.json',
        query: '',
        requestId: 0,
        skip: 0,
        type: 'search',
      },
      { id: 'Serilog', requestId: 1, type: 'loadPackageDetails' },
      { id: 'Serilog', requestId: 1, type: 'loadPackageDetails', version: '4.2.0-beta.1+sha' },
      {
        id: 'Serilog',
        projectUris: ['file:///App.csproj'],
        type: 'installPackage',
        version: '4.2.0',
      },
      { id: 'Serilog', projectUris: ['file:///App.csproj'], type: 'uninstallPackage' },
      { ids: ['Serilog', 'Polly'], projectUris: ['file:///App.csproj'], type: 'updatePackages' },
      { held: true, id: 'Serilog', projectUris: ['file:///App.csproj'], type: 'setHold' },
      {
        id: 'Serilog',
        origin: 'consolidate',
        projectUris: ['file:///App.csproj'],
        type: 'installPackage',
        version: '4.2.0',
      },
    ];

    for (const message of valid) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('rejects unknown types, prototype keys and malformed payloads', () => {
    const invalid: unknown[] = [
      null,
      [],
      'refresh',
      { type: 'deleteProject' },
      { type: 'refresh' },
      { type: 'toString' },
      { type: '__proto__' },
      { name: 4, type: 'removeSource', workspaceFolderUri: 'file:///sample' },
      { name: '', type: 'removeSource', workspaceFolderUri: 'file:///sample' },
      { name: 'x'.repeat(257), type: 'removeSource', workspaceFolderUri: 'file:///sample' },
      { query: 'x', requestId: -1, skip: 0, type: 'search' },
      { query: 'x', requestId: 1.5, skip: 0, type: 'search' },
      { query: 'x', requestId: 1, skip: 10_001, type: 'search' },
      { query: 'x'.repeat(257), requestId: 1, skip: 0, type: 'search' },
      { id: '$(Injected)', requestId: 1, type: 'loadPackageDetails' },
      { id: 'Serilog', projectUris: [], type: 'installPackage', version: '4.2.0' },
      {
        id: 'Serilog',
        projectUris: ['file:///App.csproj'],
        type: 'installPackage',
        version: '4.2.0" Evil="',
      },
      { id: 'Serilog', projectUris: [42], type: 'uninstallPackage' },
      { ids: ['Serilog;Polly'], projectUris: ['file:///App.csproj'], type: 'updatePackages' },
      // An update always names the projects it was shown, so one without them is refused.
      { ids: ['Serilog'], type: 'updatePackages' },
      { ids: ['Serilog'], projectUris: [], type: 'updatePackages' },
      { ids: ['Serilog'], projectUris: [42], type: 'updatePackages' },
      { ids: ['Serilog'], projectUris: 'file:///App.csproj', type: 'updatePackages' },
      { held: 'yes', id: 'Serilog', projectUris: ['file:///App.csproj'], type: 'setHold' },
      { held: true, id: 'Serilog;Polly', projectUris: ['file:///App.csproj'], type: 'setHold' },
      { held: true, id: 'Serilog', projectUris: [], type: 'setHold' },
      {
        extra: 1,
        held: true,
        id: 'Serilog',
        projectUris: ['file:///App.csproj'],
        type: 'setHold',
      },
      {
        id: 'Serilog',
        origin: 'browse',
        projectUris: ['file:///App.csproj'],
        type: 'installPackage',
        version: '4.2.0',
      },
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { available: 1, shown: false, type: 'filtersState' },
      { available: true, type: 'filtersState' },
    ];

    for (const message of invalid) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});
