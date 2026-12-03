import assert from 'node:assert/strict';

import { findWorkspaceDependencyLine } from '../extension/dependencyLine';

const find = (text: string, key: string): number | undefined =>
  findWorkspaceDependencyLine(text, key);

describe('findWorkspaceDependencyLine', () => {
  it('finds a crate in [workspace.dependencies], as a version, an inline table or a dotted key', () => {
    const text = [
      '[workspace]',
      'members = ["a"]',
      '',
      '[workspace.dependencies]',
      'serde = "1"',
      'log = { version = "0.4", default-features = false }',
      'rand.version = "0.8"',
    ].join('\n');

    assert.equal(find(text, 'serde'), 4);
    assert.equal(find(text, 'log'), 5);
    assert.equal(find(text, 'rand'), 6);
  });

  it('finds a quoted key, a key with spaces around the equals sign, and the table form', () => {
    assert.equal(find('[workspace.dependencies]\n"serde" = "1"', 'serde'), 1);
    assert.equal(find('[workspace.dependencies]\n  \'serde\'   =   "1"', 'serde'), 1);
    assert.equal(find('[workspace.dependencies.serde]\nversion = "1"', 'serde'), 0);
    assert.equal(find('[ workspace . dependencies ]\nserde = "1"', 'serde'), 1);
  });

  it('does not match the same name in another table, or a longer name', () => {
    const text = [
      '[package]',
      'name = "serde"',
      '[dependencies]',
      'serde = "1"',
      '[workspace.dependencies]',
      'serde_json = "1"',
      'my-serde = "1"',
      '# serde = "1"',
      '[dev-dependencies]',
      'serde = "1"',
    ].join('\n');

    assert.equal(find(text, 'serde'), undefined);
    assert.equal(find(text, 'serde_json'), 5);
  });

  it('reads nothing from a key that is not a crate name', () => {
    for (const key of ['', '.*', 'a b', '[workspace.dependencies]', 'a\nb', '..']) {
      assert.equal(find('[workspace.dependencies]\nserde = "1"', key), undefined, key);
    }
  });

  it('reads a hostile file in time that grows with its length', () => {
    const lines = '['.repeat(200_000);
    const spaces = `[${' '.repeat(200_000)}x\nserde = "1"`;
    const many = `${'[workspace.dependencies]\n'.repeat(20_000)}serde = "1"`;
    const started = performance.now();

    assert.equal(find(lines, 'serde'), undefined);
    assert.equal(find(spaces, 'serde'), undefined);
    assert.equal(find(many, 'serde'), 20_000);
    assert.ok(performance.now() - started < 1000);
  });

  it('copes with Windows line endings and a byte order mark', () => {
    assert.equal(find('﻿[workspace.dependencies]\r\nserde = "1"\r\n', 'serde'), 1);
  });
});
