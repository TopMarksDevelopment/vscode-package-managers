import assert from 'node:assert/strict';

import {
  escapeModulePath,
  isValidLookupPath,
  isValidModulePath,
  isValidVersion,
} from '../shared/names';

describe('module paths', () => {
  it('accepts the paths real modules have', () => {
    for (const path of [
      'github.com/spf13/cobra',
      'golang.org/x/text',
      'gopkg.in/yaml.v3',
      'example.test/alpha/v2',
      'example.test/Cap',
      'k8s.io/api',
      'myapp',
      'myapp/lib',
      'example.test/a~b_c-d.e',
    ]) {
      assert.equal(isValidModulePath(path), true, path);
    }
  });

  it('refuses what is not a path, and anything that could be read as an option, a URL or a file', () => {
    for (const path of [
      '',
      '-flag',
      '--',
      '-x/y',
      '/abs/path',
      'a//b',
      'a/',
      'a/./b',
      'a/../b',
      '../up',
      'a/.hidden',
      'a/b.',
      'a b',
      'a\tb',
      'a\nb',
      'a\\b',
      'a:b',
      'a@v1.0.0',
      'a?b',
      'a#b',
      'a%2fb',
      'user:pass@host.example/x',
      'https://example.test/x',
      'example.test/é',
      'example.test/\u0000',
      'example.test/a'.padEnd(513, 'a'),
      '__proto__\u0000',
    ]) {
      assert.equal(isValidModulePath(path), false, JSON.stringify(path));
    }
  });

  it('asks the proxy only about a path a proxy could have: a dot in the first element', () => {
    assert.equal(isValidLookupPath('github.com/a/b'), true);
    assert.equal(isValidLookupPath('example.test/alpha'), true);
    assert.equal(isValidLookupPath('myapp/lib'), false);
    assert.equal(isValidLookupPath('localhost/x'), false);
    assert.equal(isValidLookupPath('.com/x'), false);
    assert.equal(isValidLookupPath('-a.com/x'), false);
  });

  it('escapes an upper-case letter as the proxy protocol does, and throws for anything else', () => {
    assert.equal(escapeModulePath('example.test/Cap'), 'example.test/!cap');
    assert.equal(escapeModulePath('github.com/Azure/Go-SDK'), 'github.com/!azure/!go-!s!d!k');
    assert.throws(() => escapeModulePath('a b'), /not a valid module path/u);
    assert.throws(() => escapeModulePath('../x'), /not a valid module path/u);
  });
});

describe('module versions', () => {
  it('accepts releases, pre-releases, pseudo-versions and +incompatible', () => {
    for (const version of [
      'v0.0.0',
      'v1.2.3',
      'v10.20.30',
      'v1.0.0-rc.1',
      'v1.0.0-alpha',
      'v1.0.0-a-b',
      'v1.0.0-beta.11',
      'v1.0.0+build.5',
      'v2.0.0+incompatible',
      'v0.0.0-20240102030405-abcdef123456',
      'v1.0.1-0.20240102030405-abcdef123456',
    ]) {
      assert.equal(isValidVersion(version), true, version);
    }
  });

  it('refuses what Go dropped from a list, and anything that starts like an option', () => {
    for (const version of [
      '',
      'v1',
      'v1.2',
      '1.0.0',
      'V1.0.0',
      'v01.0.0',
      'v1.0.0-',
      'v1.0.0-01',
      'v1.0.0-alpha..1',
      'v1.0.0+',
      'v1.0.0+a..b',
      '-v1.0.0',
      'v1.0.0 ',
      'v1.0.0\n',
      'v1.0.0;rm',
      'latest',
      'none',
      'v1.0.0-' + 'a'.repeat(200),
      'v99999999999.0.0',
    ]) {
      assert.equal(isValidVersion(version), false, JSON.stringify(version));
    }
  });
});
