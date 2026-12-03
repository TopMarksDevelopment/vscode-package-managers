import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import {
  buildRegistryConfig,
  DEFAULT_REGISTRY,
  parseNpmrc,
  RegistryConfig,
} from '../extension/npmrc';

const build = (text: string, environment: Record<string, string> = {}) =>
  buildRegistryConfig([parseNpmrc(text, environment)]);

describe('parseNpmrc', () => {
  it('reads keys and values, skipping comments, sections and blank lines', () => {
    const { entries, problems } = parseNpmrc(
      [
        '; a comment',
        '# another',
        '',
        '[section]',
        'registry = https://registry.example.test/ ; trailing comment',
        '@corp:registry=https://corp.example.test/npm/',
        'bare-flag',
      ].join('\n'),
      {},
    );

    assert.deepEqual(
      [...entries],
      [
        ['registry', 'https://registry.example.test/'],
        ['@corp:registry', 'https://corp.example.test/npm/'],
      ],
    );
    assert.deepEqual(problems, []);
  });

  it('unquotes quoted values and keeps an escaped comment character', () => {
    const { entries } = parseNpmrc('a="x ; y"\nb=\'p # q\'\nc=one\\;two', {});

    assert.deepEqual(
      [...entries],
      [
        ['a', 'x ; y'],
        ['b', 'p # q'],
        ['c', 'one;two'],
      ],
    );
  });

  it('expands environment variables in keys and values', () => {
    const { entries } = parseNpmrc('//${HOST}/:_authToken=${TOKEN}', {
      HOST: 'registry.example.test',
      TOKEN: 'abc',
    });

    assert.deepEqual([...entries], [['//registry.example.test/:_authToken', 'abc']]);
  });

  it('skips an entry whose variable is unset, naming the key but never a value', () => {
    const { entries, problems } = parseNpmrc('//registry.example.test/:_authToken=${MISSING}', {});

    assert.equal(entries.size, 0);
    assert.equal(problems.length, 1);
    assert.match(problems[0] ?? '', /_authToken was skipped/u);
  });

  it('leaves an escaped variable reference literal', () => {
    const { entries } = parseNpmrc('a=\\${NOT_EXPANDED}', {});

    assert.equal(entries.get('a'), '${NOT_EXPANDED}');
  });

  it('expands references the way it always has, around backslashes and braces', () => {
    const environment = { A: '1', B: '2' };
    const read = (value: string): string | undefined =>
      parseNpmrc(`k=${value}`, environment).entries.get('k');

    assert.equal(read('x${A}y${B}z'), 'x1y2z');
    assert.equal(read('\\\\${A}'), '\\\\1');
    assert.equal(read('\\\\\\${A}'), '\\\\${A}');
    assert.equal(read('${}${A}'), '${}1');
    assert.equal(read('${A'), '${A');
    assert.equal(read('${A}}'), '1}');
    assert.equal(read('${${A}'), undefined);
    assert.equal(read('$${A}'), '$1');
  });

  it('reads a line in time that does not grow with the backslashes or opening braces in it', () => {
    // A repository writes the file, and it is read whenever the workspace is trusted and opened.
    for (const text of [
      '\\'.repeat(60_000),
      '${'.repeat(30_000),
      `${'\\'.repeat(30_000)}${'${'}`,
    ]) {
      assertFast('a value', () => parseNpmrc(`k=${text}\n`, { A: '1' }));
      assertFast('a key', () => parseNpmrc(`${text}=v\n`, { A: '1' }));
    }
  });
});

describe('buildRegistryConfig', () => {
  it('defaults to the public registry', () => {
    const { config } = build('');

    assert.equal(config.defaultRegistry, DEFAULT_REGISTRY);
    assert.equal(config.usesDefaultRegistry, true);
    assert.equal(config.registryFor('@scope/x'), DEFAULT_REGISTRY);
  });

  it('applies a default registry and routes scopes to their own', () => {
    const { config } = build(
      'registry=https://mirror.example.test/npm/\n@corp:registry=https://corp.example.test/\n',
    );

    assert.equal(config.registryFor('left-pad'), 'https://mirror.example.test/npm');
    assert.equal(config.registryFor('@corp/ui'), 'https://corp.example.test');
    assert.equal(config.registryFor('@other/ui'), 'https://mirror.example.test/npm');
    assert.equal(config.usesDefaultRegistry, false);
  });

  it('lets a later layer override an earlier one', () => {
    const { config } = buildRegistryConfig([
      parseNpmrc('registry=https://user.example.test/', {}),
      parseNpmrc('registry=https://project.example.test/', {}),
    ]);

    assert.equal(config.defaultRegistry, 'https://project.example.test');
  });

  it('rejects a registry address that carries credentials', () => {
    const { config, problems } = build('registry=https://user:secret@registry.example.test/');

    assert.equal(config.defaultRegistry, DEFAULT_REGISTRY);
    assert.equal(problems.length, 1);
    assert.doesNotMatch(problems[0] ?? '', /secret/u);
  });

  it('ignores credentials that are not tied to a registry, as npm does', () => {
    const { config, problems } = build('_authToken=abc');

    assert.equal(config.authorizationFor(`${DEFAULT_REGISTRY}/left-pad`), undefined);
    assert.match(problems[0] ?? '', /without a registry prefix/u);
  });

  describe('authorizationFor', () => {
    it('signs requests with a token for the registry that owns it', () => {
      const { config } = build('//registry.example.test/:_authToken=abc123');

      assert.equal(
        config.authorizationFor('https://registry.example.test/left-pad'),
        'Bearer abc123',
      );
    });

    it('never sends a credential to another host, even a lookalike', () => {
      const { config } = build('//registry.example.test/:_authToken=abc123');

      assert.equal(config.authorizationFor('https://registry.example.test.evil.test/x'), undefined);
      assert.equal(config.authorizationFor('https://evil.test/registry.example.test/'), undefined);
      assert.equal(config.authorizationFor('https://registry.npmjs.org/x'), undefined);
    });

    it('prefers the most specific location', () => {
      const { config } = build(
        '//host.example.test/:_authToken=broad\n//host.example.test/team/npm/:_authToken=narrow',
      );

      assert.equal(
        config.authorizationFor('https://host.example.test/team/npm/pkg'),
        'Bearer narrow',
      );
      assert.equal(config.authorizationFor('https://host.example.test/other/pkg'), 'Bearer broad');
    });

    it('does not apply a path-specific credential to the rest of the host', () => {
      const { config } = build('//host.example.test/team/npm/:_authToken=narrow');

      assert.equal(config.authorizationFor('https://host.example.test/other/pkg'), undefined);
    });

    it('supports _auth and a username with a base64 _password', () => {
      const encoded = Buffer.from('ann:pa55', 'utf8').toString('base64');
      const { config } = build(
        [
          `//a.example.test/:_auth=${encoded}`,
          '//b.example.test/:username=ann',
          `//b.example.test/:_password=${Buffer.from('pa55').toString('base64')}`,
        ].join('\n'),
      );

      assert.equal(config.authorizationFor('https://a.example.test/x'), `Basic ${encoded}`);
      assert.equal(config.authorizationFor('https://b.example.test/x'), `Basic ${encoded}`);
    });

    it('does not send credentials over plain HTTP except to the local machine', () => {
      const { config } = build(
        '//remote.example.test/:_authToken=abc\n//localhost:4873/:_authToken=local',
      );

      assert.equal(config.authorizationFor('http://remote.example.test/x'), undefined);
      assert.equal(config.authorizationFor('http://localhost:4873/x'), 'Bearer local');
    });

    it('treats a default port as absent when matching', () => {
      const { config } = build('//registry.example.test:443/:_authToken=abc');

      assert.equal(config.authorizationFor('https://registry.example.test/x'), 'Bearer abc');
    });

    it('drops a credential that could add headers to the request', () => {
      const { config, problems } = build(
        '//registry.example.test/npm/t0k3n/:_authToken="abc\\ndef"',
      );

      assert.equal(config.authorizationFor('https://registry.example.test/npm/t0k3n/x'), undefined);
      assert.equal(problems.length, 1);
      assert.match(problems[0] ?? '', /registry\.example\.test was ignored/u);
      assert.doesNotMatch(problems[0] ?? '', /abc|def|t0k3n/u);
    });
  });

  it('names registries that hold credentials but are not served over HTTPS', () => {
    const { config } = build(
      'registry=http://plain.example.test/\n//plain.example.test/:_authToken=abc',
    );

    assert.deepEqual(config.insecureCredentialHosts(), ['plain.example.test']);
  });

  it('keeps secrets out of the routing summary but in the signature that detects changes', () => {
    const first = build('//registry.example.test/:_authToken=one').config;
    const second = build('//registry.example.test/:_authToken=two').config;

    assert.equal(first.routing, second.routing);
    assert.notEqual(first.signature, second.signature);
    assert.doesNotMatch(first.routing, /one/u);
    assert.equal(RegistryConfig.DEFAULT.signature, build('').config.signature);
  });
});
