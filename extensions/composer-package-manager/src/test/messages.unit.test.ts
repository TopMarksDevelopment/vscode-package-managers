import assert from 'node:assert/strict';

import { isWebviewToExtensionMessage } from '../shared/messages';
import {
  isReservedRepositoryId,
  isValidConstraint,
  isValidPackageName,
  isValidRepositoryId,
  isValidVersion,
} from '../shared/names';

describe('isWebviewToExtensionMessage', () => {
  it('accepts known messages with valid payloads', () => {
    const valid: unknown[] = [
      { type: 'ready' },
      { type: 'openFile', uri: 'file:///app/composer.json' },
      { includePrerelease: true, type: 'setIncludePrerelease' },
      { available: true, shown: false, type: 'filtersState' },
      { query: 'monolog', requestId: 3, skip: 20, type: 'search' },
      { query: '', requestId: 0, skip: 0, type: 'search' },
      { id: 'monolog/monolog', requestId: 1, type: 'loadPackageDetails' },
      { id: 'psr/log', requestId: 1, type: 'loadPackageDetails', version: '3.0.2' },
      { id: 'psr/log', requestId: 1, type: 'loadPackageDetails', version: 'v1.0.0-RC1' },
      {
        id: 'psr/log',
        projectUris: ['file:///app/composer.json'],
        type: 'installPackage',
        version: '3.0.2',
      },
      {
        id: 'psr/log',
        projectUris: ['file:///app/composer.json', 'file:///lib/composer.json'],
        type: 'installPackage',
        version: 'v1.0.0-RC1',
      },
      { id: 'psr/log', projectUris: ['file:///app/composer.json'], type: 'uninstallPackage' },
      {
        ids: ['psr/log', 'monolog/monolog'],
        lockOnly: false,
        projectUris: ['file:///app/composer.json'],
        type: 'updatePackages',
      },
      {
        ids: ['psr/log'],
        lockOnly: true,
        projectUris: ['file:///app/composer.json'],
        type: 'updatePackages',
      },
      {
        ids: ['psr/log', 'monolog/monolog'],
        projectUris: ['file:///app/composer.json', 'file:///lib/composer.json'],
        type: 'consolidatePackages',
      },
      { held: true, id: 'psr/log', projectUris: ['file:///app/composer.json'], type: 'setHold' },
      {
        address: 'https://repo.acme.test/',
        id: 'acme-private',
        projectUri: 'file:///app/composer.json',
        type: 'addSource',
      },
      { id: 'acme-private', projectUri: 'file:///app/composer.json', type: 'removeSource' },
    ];

    for (const message of valid) {
      assert.equal(isWebviewToExtensionMessage(message), true, JSON.stringify(message));
    }
  });

  it('rejects malformed messages, and the repository messages in any shape but the current one', () => {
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
      { includePrerelease: 'yes', type: 'setIncludePrerelease' },
      { available: 1, shown: false, type: 'filtersState' },
      { available: true, type: 'filtersState' },
      { type: 'openFile', uri: '' },
      { type: 'addSource' },
      { key: 'x', type: 'removeSource' },
    ];

    for (const message of invalid) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });

  it('rejects names and versions that could become URLs or command arguments', () => {
    const hostile: unknown[] = [
      { id: '--no-plugins', requestId: 1, type: 'loadPackageDetails' },
      { id: 'Monolog/Monolog', requestId: 1, type: 'loadPackageDetails' },
      { id: 'a b/c', requestId: 1, type: 'loadPackageDetails' },
      { id: 'psr/log', requestId: 1, type: 'loadPackageDetails', version: '^3.0' },
      { id: 'psr/log', requestId: 1, type: 'loadPackageDetails', version: '3.0.2;calc' },
      { id: 'psr/log', requestId: 1, type: 'loadPackageDetails', version: '"3.0.2"' },
      { id: 'psr/log', requestId: 1, type: 'loadPackageDetails', version: 'dev-main' },
    ];

    for (const message of hostile) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});

describe('change messages', () => {
  const PROJECTS = ['file:///app/composer.json'];
  const install = (overrides: Record<string, unknown>): unknown => ({
    id: 'psr/log',
    projectUris: PROJECTS,
    type: 'installPackage',
    version: '3.0.2',
    ...overrides,
  });
  it('accepts an install that asks for the development section, and nothing else as a section', () => {
    assert.equal(isWebviewToExtensionMessage(install({ kind: 'development' })), true);

    for (const kind of ['runtime', 'require-dev', '', 1, null, {}]) {
      assert.equal(isWebviewToExtensionMessage(install({ kind })), false, JSON.stringify(kind));
    }
  });

  const uninstall = (overrides: Record<string, unknown>): unknown => ({
    id: 'psr/log',
    projectUris: PROJECTS,
    type: 'uninstallPackage',
    ...overrides,
  });
  const update = (overrides: Record<string, unknown>): unknown => ({
    ids: ['psr/log'],
    lockOnly: false,
    projectUris: PROJECTS,
    type: 'updatePackages',
    ...overrides,
  });

  const consolidate = (overrides: Record<string, unknown>): unknown => ({
    ids: ['psr/log'],
    projectUris: PROJECTS,
    type: 'consolidatePackages',
    ...overrides,
  });

  it('refuses a hold with a held that is not a boolean, a bad name, or extra fields', () => {
    for (const message of [
      { held: 'yes', id: 'psr/log', projectUris: PROJECTS, type: 'setHold' },
      { held: true, id: '--no-plugins', projectUris: PROJECTS, type: 'setHold' },
      { held: true, id: 'psr/log', projectUris: 'file:///app/composer.json', type: 'setHold' },
      { extra: 1, held: true, id: 'psr/log', projectUris: PROJECTS, type: 'setHold' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });

  it('rejects a package name that could be an option, a shell command or another package', () => {
    for (const id of [
      '--no-plugins',
      '-W',
      '--ignore-platform-reqs',
      'Psr/Log',
      'psr/log ',
      'a b/c',
      'psr/log && calc',
      'psr/log;calc',
      '$(calc)/x',
      'psr/log"',
      'psr/log%',
      'psr/log\nx/y',
      'psr/log\u0000',
      'a/b/c',
      `a/${'b'.repeat(260)}`,
      '',
      42,
      null,
      undefined,
      ['psr/log'],
      { toString: () => 'psr/log' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(install({ id })), false, JSON.stringify(id));
      assert.equal(isWebviewToExtensionMessage(uninstall({ id })), false, JSON.stringify(id));
      assert.equal(isWebviewToExtensionMessage(update({ ids: [id] })), false, JSON.stringify(id));
      assert.equal(isWebviewToExtensionMessage(update({ ids: ['psr/log', id] })), false);
      assert.equal(isWebviewToExtensionMessage(consolidate({ ids: [id] })), false);
      assert.equal(isWebviewToExtensionMessage(consolidate({ ids: ['psr/log', id] })), false);
    }
  });

  it('rejects a version that is a constraint, an option, a branch or shell syntax', () => {
    for (const version of [
      '^3.0',
      '~3.0',
      '>=3.0',
      '3.*',
      'dev-main',
      '3.x-dev',
      '3.0.2 --ignore-platform-reqs',
      '3.0.2 && calc',
      '3.0.2;calc',
      '"3.0.2"',
      '%1',
      '3.0.2\n',
      '--no-scripts',
      '',
      3,
      null,
      undefined,
      ['3.0.2'],
    ]) {
      assert.equal(
        isWebviewToExtensionMessage(install({ version })),
        false,
        JSON.stringify(version),
      );
    }
  });

  it('rejects project locations that are missing, not text or beyond any plausible size', () => {
    for (const projectUris of [
      undefined,
      null,
      'file:///app/composer.json',
      [],
      [''],
      [42],
      [null],
      [['file:///app/composer.json']],
      [{ uri: 'file:///app/composer.json' }],
      ['file:///a'.padEnd(4097, 'a')],
      Array.from({ length: 1001 }, (_, index) => `file:///p${index}/composer.json`),
    ]) {
      const label = JSON.stringify(projectUris)?.slice(0, 60);

      assert.equal(isWebviewToExtensionMessage(install({ projectUris })), false, label);
      assert.equal(isWebviewToExtensionMessage(uninstall({ projectUris })), false, label);
      assert.equal(isWebviewToExtensionMessage(update({ projectUris })), false, label);
      assert.equal(isWebviewToExtensionMessage(consolidate({ projectUris })), false, label);
    }
  });

  it('rejects an update that names no package, because Composer would update them all', () => {
    for (const ids of [undefined, null, [], 'psr/log', 42, { 0: 'psr/log' }]) {
      assert.equal(isWebviewToExtensionMessage(update({ ids })), false, JSON.stringify(ids));
    }

    assert.equal(
      isWebviewToExtensionMessage(
        update({ ids: Array.from({ length: 1001 }, (_, index) => `a/p${index}`) }),
      ),
      false,
    );
    assert.equal(
      isWebviewToExtensionMessage(
        update({ ids: Array.from({ length: 1000 }, (_, index) => `a/p${index}`) }),
      ),
      true,
    );
  });

  it('rejects a consolidation that names no package, because it would mean every one', () => {
    for (const ids of [undefined, null, [], 'psr/log', 42, { 0: 'psr/log' }]) {
      assert.equal(isWebviewToExtensionMessage(consolidate({ ids })), false, JSON.stringify(ids));
    }
  });

  it('never takes a constraint, a version or anything else from the webview for a consolidation', () => {
    for (const extra of [
      { constraint: '^1.0' },
      { constraint: '^1.0 || ^2.0' },
      { constraint: '--no-plugins' },
      { version: '1.0.0' },
      { lockOnly: true },
      { command: 'composer require a/b' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(consolidate(extra)), false, JSON.stringify(extra));
    }

    assert.equal(isWebviewToExtensionMessage(consolidate({})), true);
  });

  it('wants to know whether an update may change a constraint, as a boolean', () => {
    for (const lockOnly of [undefined, null, 'true', 1, 0, {}, []]) {
      assert.equal(
        isWebviewToExtensionMessage(update({ lockOnly })),
        false,
        JSON.stringify(lockOnly),
      );
    }
  });
});

describe('repository messages', () => {
  const PROJECT = 'file:///app/composer.json';
  const add = (overrides: Record<string, unknown> = {}): unknown => ({
    address: 'https://repo.acme.test/',
    id: 'acme',
    projectUri: PROJECT,
    type: 'addSource',
    ...overrides,
  });
  const remove = (overrides: Record<string, unknown> = {}): unknown => ({
    id: 'acme',
    projectUri: PROJECT,
    type: 'removeSource',
    ...overrides,
  });
  const HOSTILE_IDS: unknown[] = [
    '',
    '--unset',
    '-x',
    '.x',
    'a b',
    'a;calc',
    'a&b',
    'a"b',
    'a%b',
    'a^b',
    '$(calc)',
    '../x',
    'a/b',
    'a\nb',
    'a\u0000',
    'é',
    '0',
    '12',
    'a'.repeat(65),
    42,
    null,
    undefined,
    ['acme'],
    { toString: () => 'acme' },
  ];

  it('rejects an id that could be an option, a position, a path or shell syntax, for both messages', () => {
    for (const id of HOSTILE_IDS) {
      assert.equal(isWebviewToExtensionMessage(add({ id })), false, JSON.stringify(id));
      assert.equal(isWebviewToExtensionMessage(remove({ id })), false, JSON.stringify(id));
    }
  });

  it('passes the id of Packagist on to the planner, which refuses it with a reason the user sees', () => {
    for (const id of ['packagist', 'packagist.org']) {
      assert.equal(isWebviewToExtensionMessage(add({ id })), true, id);
    }
  });

  it('wants a project location that is text of a plausible size, and only one', () => {
    for (const projectUri of [
      undefined,
      null,
      '',
      42,
      [PROJECT],
      { uri: PROJECT },
      'file:///a'.padEnd(4097, 'a'),
    ]) {
      const label = JSON.stringify(projectUri)?.slice(0, 40);

      assert.equal(isWebviewToExtensionMessage(add({ projectUri })), false, label);
      assert.equal(isWebviewToExtensionMessage(remove({ projectUri })), false, label);
    }

    assert.equal(
      isWebviewToExtensionMessage(add({ projectUri: undefined, projectUris: [PROJECT] })),
      false,
    );
  });

  it('takes the address as text of a plausible size, and leaves judging it to the host', () => {
    for (const address of [undefined, null, 42, ['https://repo.acme.test/'], { href: 'x' }, true]) {
      assert.equal(isWebviewToExtensionMessage(add({ address })), false, JSON.stringify(address));
    }

    assert.equal(isWebviewToExtensionMessage(add({ address: 'x'.repeat(4097) })), false);

    // These reach the host, which refuses each with a reason shown to the user. Were the message
    // refused instead, a credential pasted by mistake would be dropped with nothing said.
    for (const address of [
      '',
      'not a url',
      'http://repo.acme.test/',
      'https://deploy:secret@repo.acme.test/',
      'https://repo.acme.test/?a=1&b=2',
      'x'.repeat(4096),
    ]) {
      assert.equal(isWebviewToExtensionMessage(add({ address })), true, address.slice(0, 30));
    }
  });

  it('takes a repository type for an Add, and only one of the three it can add', () => {
    for (const repositoryType of ['composer', 'vcs', 'path']) {
      assert.equal(isWebviewToExtensionMessage(add({ repositoryType })), true, repositoryType);
    }

    for (const repositoryType of [
      'artifact',
      'package',
      'github',
      '',
      'VCS',
      1,
      null,
      {},
      ['vcs'],
    ]) {
      assert.equal(
        isWebviewToExtensionMessage(add({ repositoryType })),
        false,
        JSON.stringify(repositoryType),
      );
    }

    assert.equal(isWebviewToExtensionMessage(remove({ repositoryType: 'vcs' })), false);
  });

  it('carries nothing beyond a project, an id and, for an Add, an address', () => {
    for (const extra of [
      { url: 'https://repo.acme.test/' },
      { command: 'composer config repositories.x vcs y' },
      { append: true },
      { global: true },
      { file: 'other.json' },
      { projectUris: [PROJECT] },
      { constraint: '^1.0' },
      { options: { only: ['a/b'] } },
    ]) {
      assert.equal(isWebviewToExtensionMessage(add(extra)), false, JSON.stringify(extra));
      assert.equal(isWebviewToExtensionMessage(remove(extra)), false, JSON.stringify(extra));
    }

    assert.equal(
      isWebviewToExtensionMessage(remove({ address: 'https://repo.acme.test/' })),
      false,
    );
    assert.equal(
      isWebviewToExtensionMessage(
        JSON.parse('{"__proto__":{"x":1},"id":"a","projectUri":"file:///a","type":"removeSource"}'),
      ),
      false,
    );
  });

  it('is not satisfied by a message of the old shapes, or by one with a field missing', () => {
    for (const message of [
      { type: 'addSource' },
      { key: 'x', type: 'removeSource' },
      { id: 'acme', projectUri: PROJECT, type: 'addSource' },
      { address: 'https://repo.acme.test/', projectUri: PROJECT, type: 'addSource' },
      { address: 'https://repo.acme.test/', id: 'acme', type: 'addSource' },
      { id: 'acme', type: 'removeSource' },
      { projectUri: PROJECT, type: 'removeSource' },
    ]) {
      assert.equal(isWebviewToExtensionMessage(message), false, JSON.stringify(message));
    }
  });
});

describe('Composer names and versions', () => {
  it("follows Composer's own rule for package names", () => {
    for (const name of ['psr/log', 'monolog/monolog', 'a/b', 'vendor.name/pkg_name', 'a-b/c--d']) {
      assert.equal(isValidPackageName(name), true, name);
    }

    for (const name of [
      'psr',
      'psr/',
      '/log',
      'Psr/Log',
      'psr/log/extra',
      'psr/-log',
      '-psr/log',
      'psr/log ',
      'psr/log"',
      'psr/lo%67',
      'psr/log^1',
      `a/${'b'.repeat(260)}`,
    ]) {
      assert.equal(isValidPackageName(name), false, name);
    }
  });

  it('accepts concrete versions only', () => {
    for (const version of [
      '1',
      '1.2',
      '1.2.3',
      'v1.2.3',
      '1.2.3.4',
      '1.0.0-RC1',
      '1.0.0-beta.2',
      '2024.01.15',
    ]) {
      assert.equal(isValidVersion(version), true, version);
    }

    for (const version of [
      '',
      '^1.2',
      '~1',
      '>=1.0',
      '1.*',
      '1.2.3 ',
      'dev-main',
      '1.x-dev',
      '1.0.0+build',
      '1;2',
      '%1',
      '1.0.0-dev',
    ]) {
      assert.equal(isValidVersion(version), false, version);
    }
  });

  it('names a repository with letters, digits, dots, hyphens and underscores, and never a position', () => {
    for (const id of ['acme', 'Acme.Private', 'a', '1st-party', 'acme_2', 'a'.repeat(64), '0a']) {
      assert.equal(isValidRepositoryId(id), true, id);
    }

    for (const id of ['', '0', '007', '-a', '.a', '_a', 'a b', 'a/b', 'a:b', 'é', 'a'.repeat(65)]) {
      assert.equal(isValidRepositoryId(id), false, id);
    }
  });

  it('keeps the ids of Packagist for Packagist, however they are cased', () => {
    for (const id of ['packagist', 'packagist.org', 'PACKAGIST', 'Packagist.Org']) {
      assert.equal(isReservedRepositoryId(id), true, id);
    }

    for (const id of ['packagist2', 'my-packagist', 'packagist.org.mirror', 'packagistorg']) {
      assert.equal(isReservedRepositoryId(id), false, id);
    }
  });

  it('accepts only the constraints the manager is willing to put in a command', () => {
    for (const constraint of [
      '1.2.3',
      'v1.2.3',
      '1.0.0-RC1',
      '^1.6',
      '^0.3.1',
      '~1.6',
      '~1.6.0',
      '^1.0.0-beta.2',
      '1.6.*',
      '1.*',
      'v2.*',
      '*',
    ]) {
      assert.equal(isValidConstraint(constraint), true, constraint);
    }

    for (const constraint of [
      '',
      '>=1.0',
      '<2.0',
      '>1.0 <2.0',
      '^1.0 || ^2.0',
      '^1.0 | ^2.0',
      '1.0 - 2.0',
      '!=1.5',
      '^1.0, ^1.2',
      '^1.0 ',
      ' ^1.0',
      '^1.0\n',
      '^1.0"',
      '^1.0&calc',
      '%PATH%',
      '!x',
      '--no-plugins',
      '-W',
      'dev-main',
      '1.x-dev',
      '^1.0@dev',
      '^1.0 as 2.0',
      '^',
      '~',
      '^^1.0',
      '~>1.0',
      '1.*.3',
      '*.1',
      '**',
      '^1.2.3.4.5',
      '^1.0' + String.fromCharCode(0),
      '$(calc)',
      '^1.0;1',
    ]) {
      assert.equal(isValidConstraint(constraint), false, JSON.stringify(constraint));
    }
  });
});
