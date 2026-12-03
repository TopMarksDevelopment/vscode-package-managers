import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { GoReadError, MAX_GO_MOD_CHARACTERS, parseGoMod } from '../extension/goMod';
import { goVersion, ScratchGo } from './support/realGo';

const FIXTURES = path.join(__dirname, 'fixtures', 'go');

interface GoJson {
  readonly Exclude?: readonly { Path: string; Version: string }[];
  readonly Go?: string;
  readonly Module: { Deprecated?: string; Path: string };
  readonly Replace?: readonly {
    New: { Path: string; Version?: string };
    Old: { Path: string; Version?: string };
  }[];
  readonly Require?: readonly { Indirect?: boolean; Path: string; Version: string }[];
  readonly Retract?: readonly { High: string; Low: string; Rationale?: string }[];
  readonly Toolchain?: string;
}

describe('parseGoMod', () => {
  it('reads what Go reads of a file with every directive in every form (go mod edit -json)', () => {
    const text = readFileSync(path.join(FIXTURES, 'kitchen.go.mod'), 'utf8');
    const expected = JSON.parse(
      readFileSync(path.join(FIXTURES, 'kitchen.json'), 'utf8'),
    ) as GoJson;
    const mod = parseGoMod(text);

    assert.equal(mod.modulePath, expected.Module.Path);
    assert.equal(mod.deprecated, expected.Module.Deprecated);
    assert.equal(mod.goVersion, expected.Go);
    assert.equal(mod.toolchain, expected.Toolchain);
    assert.deepEqual(
      mod.requires.map((item) => [item.path, item.version, item.indirect]),
      (expected.Require ?? []).map((item) => [item.Path, item.Version, item.Indirect === true]),
    );
    assert.deepEqual(
      mod.excludes.map((item) => [item.path, item.version]),
      (expected.Exclude ?? []).map((item) => [item.Path, item.Version]),
    );
    assert.deepEqual(
      mod.replaces.map((item) => [item.path, item.version, item.to.kind]),
      (expected.Replace ?? []).map((item) => [
        item.Old.Path,
        item.Old.Version,
        item.New.Version === undefined ? 'folder' : 'module',
      ]),
    );
    assert.deepEqual(
      mod.retracts.map((item) => [item.low, item.high]),
      (expected.Retract ?? []).map((item) => [item.Low, item.High]),
    );
  });

  it('keeps the module a replacement names and never the folder', () => {
    const mod = parseGoMod(
      [
        'module example.test/a',
        'require example.test/b v1.0.0',
        'replace example.test/b => ../secret/place',
        'replace example.test/c v1.0.0 => example.test/d v1.1.0',
      ].join('\n'),
    );

    assert.deepEqual(mod.replaces[0]?.to, { kind: 'folder' });
    assert.deepEqual(mod.replaces[1]?.to, {
      kind: 'module',
      path: 'example.test/d',
      version: 'v1.1.0',
    });
    assert.ok(!JSON.stringify(mod).includes('secret'));
  });

  it('reads a block, a comment inside it, CRLF line ends and a trailing comment on the closing line', () => {
    const mod = parseGoMod(
      'module m.example/x\r\n\r\nrequire (\r\n\t// why\r\n\texample.test/a v1.0.0\r\n) // done\r\n',
    );

    assert.deepEqual(
      mod.requires.map((item) => item.path),
      ['example.test/a'],
    );
  });

  it('reads indirect as Go does: `// indirect`, `//indirect` and `// indirect; reason`', () => {
    const mod = parseGoMod(
      [
        'module m.example/x',
        'require example.test/a v1.0.0 // indirect',
        'require example.test/b v1.0.0 //indirect',
        'require example.test/c v1.0.0 // indirect; because',
        'require example.test/d v1.0.0 // indirectly',
        'require example.test/e v1.0.0 // not indirect',
      ].join('\n'),
    );

    assert.deepEqual(
      mod.requires.map((item) => item.indirect),
      [true, true, true, false, false],
    );
  });

  it('takes a deprecation only from the comment paragraph above the module line', () => {
    const above = parseGoMod(
      '// Package x.\n//\n// Deprecated: use y,\n// it is better.\n//\n// More.\nmodule example.test/x\n',
    );
    assert.equal(above.deprecated, 'use y, it is better.');

    assert.equal(parseGoMod('// Deprecated: x\n\nmodule example.test/x\n').deprecated, undefined);
    assert.equal(parseGoMod('module example.test/x // Deprecated: no\n').deprecated, undefined);
    assert.equal(parseGoMod('module example.test/x\n').deprecated, undefined);
  });

  it('cuts a deprecation that is very long', () => {
    const mod = parseGoMod(`// Deprecated: ${'x'.repeat(5000)}\nmodule example.test/x\n`);

    assert.ok((mod.deprecated?.length ?? 0) <= 500);
  });

  it('reads past the directives it does not use, and says so for one it does not know', () => {
    const mod = parseGoMod(
      [
        'module example.test/x',
        'go 1.25',
        'ignore ./node_modules',
        'tool example.test/x/cmd',
        'godebug default=go1.21',
        'future thing',
        'future (',
        '  a',
        ')',
      ].join('\n'),
    );

    assert.deepEqual(mod.unknownDirectives, ['future']);
    assert.equal(mod.goVersion, '1.25');
  });

  it('refuses what Go refuses, with the line', () => {
    for (const [text, reason] of [
      ['module m.example/x\nrequire ( example.test/a v1.0.0 )\n', /line 2/u],
      ['module m.example/x\nrequire (example.test/a v1.0.0\n)\n', /line 2/u],
      ['module m.example/x\nrequire (\nexample.test/a v1.0.0)\n', /line 3|block/u],
      ['module m.example/x\nrequire (\nexample.test/a v1.0.0\n', /block/u],
      ['module m.example/x\nrequire example.test/a v1.0.0 example.test/b v1.0.0\n', /line 2/u],
      ['module m.example/x\nrequire example.test/a\n', /line 2/u],
      ['module m.example/x\nmodule m.example/y\n', /more than once/u],
      ['module m.example/x\ngo 1.21\ngo 1.22\n', /more than once/u],
      ['module m.example/x\nrequire example.test/a v1.0.0 /* c */\n', /line 2/u],
      ['module m.example/x\nrequire `example.test/a` v1.0.0\n', /line 2/u],
      ['﻿module m.example/x\n', /line 1/u],
      ['module m.example/x\nrequire example.test/a v1\n', /line 2/u],
      ['module m.example/x\nrequire example.test/a v1.0\n', /line 2/u],
      ['module m.example/x\nrequire -flag v1.0.0\n', /line 2/u],
      ['module m.example/x\nrequire example.test/a v1.0.0-\n', /line 2/u],
      ['module m.example/x\nreplace example.test/a => b\n', /line 2/u],
      ['module m.example/x\nreplace example.test/a v1.0.0 =>\n', /line 2/u],
      ['module m.example/x\nexclude example.test/a\n', /line 2/u],
      ['module m.example/x\nretract [v1.0.0\n', /line 2/u],
      ['module m.example/x\ngo one\n', /line 2/u],
      ['module "m.example/x\n', /line 1/u],
      ['module "m.example\\qx"\n', /line 1/u],
      ['require example.test/a v1.0.0\n', /no module/u],
      ['', /no module/u],
    ] as const) {
      assert.throws(
        () => parseGoMod(text),
        (error: unknown) => {
          assert.ok(error instanceof GoReadError, JSON.stringify(text));
          assert.match(error.message, reason, JSON.stringify(text));
          return true;
        },
      );
    }
  });

  it('accepts the escapes a path could need and no others', () => {
    assert.equal(parseGoMod('module "example.test/\\x41"\n').modulePath, 'example.test/A');
    assert.equal(parseGoMod('module "example.test/\\u0041"\n').modulePath, 'example.test/A');
    assert.throws(() => parseGoMod('module "example.test/\\\\"\n'), GoReadError);
    assert.throws(() => parseGoMod('module "example.test/\\n"\n'), GoReadError);
  });

  it('names a requirement whose path is a hostile string only as an error, never as a row', () => {
    for (const path of ['__proto__\u0000', '../../etc/passwd', 'a b', 'x;rm', '$(id)', '-p']) {
      assert.throws(
        () => parseGoMod(`module m.example/x\nrequire "${path}" v1.0.0\n`),
        GoReadError,
        path,
      );
    }
  });

  it('keeps __proto__ and constructor as ordinary names', () => {
    const mod = parseGoMod(
      'module __proto__\nrequire __proto__.test/constructor v1.0.0\nrequire constructor.test/toString v1.0.0\n',
    );

    assert.equal(mod.modulePath, '__proto__');
    assert.deepEqual(
      mod.requires.map((item) => item.path),
      ['__proto__.test/constructor', 'constructor.test/toString'],
    );
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
    assert.equal(({} as Record<string, unknown>).polluted, undefined);
  });

  it('refuses text longer than it reads, and too many directives or words', () => {
    assert.throws(
      () => parseGoMod(`module m.example/x\n${' '.repeat(MAX_GO_MOD_CHARACTERS)}`),
      /longer than/u,
    );

    const many = Array.from(
      { length: 5001 },
      (_, index) => `example.test/m${String(index)} v1.0.0`,
    );
    assert.throws(
      () => parseGoMod(`module m.example/x\nrequire (\n${many.join('\n')}\n)\n`),
      /more than/u,
    );
    assert.throws(
      () => parseGoMod(`module m.example/x\nrequire ${'a '.repeat(100)}\n`),
      GoReadError,
    );
  });

  describe('in time that grows with the text', () => {
    const shapes: Record<string, string> = {
      'one very long line': `module m.example/x\nrequire ${'a'.repeat(1_500_000)} v1.0.0\n`,
      'a long comment': `module m.example/x\n// ${'x'.repeat(1_500_000)}\n`,
      'many comment lines': `module m.example/x\n${'// x\n'.repeat(300_000)}`,
      'many blank lines': `module m.example/x\n${'\n'.repeat(1_500_000)}`,
      'many blocks that close': `module m.example/x\n${'require (\n)\n'.repeat(100_000)}`,
      'a string that never ends': `module m.example/x\nrequire "${'x'.repeat(1_500_000)}`,
      'many quotes': `module m.example/x\nrequire ${'"'.repeat(100_000)}\n`,
      'many parentheses': `module m.example/x\n${'('.repeat(500_000)}\n`,
      'long version-like runs': `module m.example/x\nrequire example.test/a v1.0.0-${'1.'.repeat(500_000)}\n`,
      'nested-looking blocks': `module m.example/x\n${'require (\n'.repeat(100_000)}`,
    };

    for (const [name, text] of Object.entries(shapes)) {
      it(`reads ${name} (or refuses it) quickly`, () => {
        const started = Date.now();

        try {
          parseGoMod(text.slice(0, MAX_GO_MOD_CHARACTERS));
        } catch (error) {
          assert.ok(error instanceof GoReadError);
        }

        assert.ok(Date.now() - started < 3000, `${name} took ${String(Date.now() - started)} ms`);
      });
    }
  });

  it('still reads the fixture as the committed answer says, when Go can be asked (skipped without Go)', async function () {
    this.timeout(30_000);

    if (!(await goVersion())) {
      this.skip();
    }

    const scratch = new ScratchGo();

    try {
      const folder = scratch.project('kitchen', {
        'go.mod': readFileSync(path.join(FIXTURES, 'kitchen.go.mod'), 'utf8'),
      });
      const answer = await scratch.go(folder, ['mod', 'edit', '-json']);

      assert.equal(answer.code, 0, answer.output);
      // Only what the reader uses: a newer Go may add fields, and that is not a failure here.
      const used = (json: string): unknown => {
        const { Exclude, Go, Module, Replace, Require, Retract, Toolchain } = JSON.parse(
          json,
        ) as GoJson;

        return { Exclude, Go, Module, Replace, Require, Retract, Toolchain };
      };

      assert.deepEqual(
        used(answer.output),
        used(readFileSync(path.join(FIXTURES, 'kitchen.json'), 'utf8')),
      );
    } finally {
      scratch.dispose();
    }
  });
});
