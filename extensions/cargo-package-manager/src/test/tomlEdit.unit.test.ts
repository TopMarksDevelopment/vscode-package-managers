import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseToml } from '../extension/toml';
import { addTable, removeTable, setString } from '../extension/tomlEdit';

const LIMIT = 2_000_000;

function edited(result: ReturnType<typeof setString>): string {
  assert.equal(result.ok, true, result.ok ? '' : result.reason);
  return (result as { readonly text: string }).text;
}

function refused(result: ReturnType<typeof setString>): string {
  assert.equal(result.ok, false, 'the edit should have been refused');
  return (result as { readonly reason: string }).reason;
}

const WS = ['workspace', 'dependencies'];

describe('setString', () => {
  it('replaces only the string, in each form a workspace dependency is written', () => {
    const cases: readonly (readonly [string, string])[] = [
      [
        '[workspace.dependencies]\nserde = "1.0" # keep\n',
        '[workspace.dependencies]\nserde = "1.2" # keep\n',
      ],
      [
        '[workspace.dependencies]\nserde = { version = \'1.0\', features = ["derive"] } # c\n',
        '[workspace.dependencies]\nserde = { version = "1.2", features = ["derive"] } # c\n',
      ],
      [
        '[workspace.dependencies.serde]\n# why\nversion = "1.0"\nfeatures = []\n',
        '[workspace.dependencies.serde]\n# why\nversion = "1.2"\nfeatures = []\n',
      ],
      [
        '[workspace.dependencies]\nserde.version = "1.0"\nserde.features = ["x"]\n',
        '[workspace.dependencies]\nserde.version = "1.2"\nserde.features = ["x"]\n',
      ],
      [
        '[workspace]\ndependencies = { serde = { version = "1.0" } }\n',
        '[workspace]\ndependencies = { serde = { version = "1.2" } }\n',
      ],
      [
        '[ workspace . "dependencies" ]\r\n"serde" = "1.0"\r\nlog = "0.4"\r\n',
        '[ workspace . "dependencies" ]\r\n"serde" = "1.2"\r\nlog = "0.4"\r\n',
      ],
    ];

    for (const [before, after] of cases) {
      const path = before.includes('version') ? [...WS, 'serde', 'version'] : [...WS, 'serde'];

      assert.equal(edited(setString(before, path, '1.2', LIMIT)), after, before);
    }
  });

  it('is not misled by headers and keys inside strings, comments and multi-line values', () => {
    const before = [
      'description = """',
      '[workspace.dependencies]',
      'serde = "9"',
      '"""',
      "notes = '''",
      'serde = "8"',
      "'''",
      '# [workspace.dependencies]',
      '# serde = "7"',
      'list = [',
      '  "[workspace.dependencies]", # serde = "6"',
      '  "serde = \\"5\\"",',
      ']',
      '[workspace.dependencies]',
      'serde = "1.0"',
      '',
    ].join('\n');

    const after = edited(setString(before, [...WS, 'serde'], '1.2', LIMIT));

    assert.equal(after, before.replace('serde = "1.0"', 'serde = "1.2"'));
  });

  it('refuses a key it cannot see, an array of tables, and a value that is not one string', () => {
    for (const [text, path] of [
      ['[workspace.dependencies]\nlog = "1"\n', [...WS, 'serde']],
      ['[[workspace.dependencies]]\nserde = "1"\n', [...WS, 'serde']],
      ['[workspace.dependencies]\nserde = """1.0"""\n', [...WS, 'serde']],
      ['[workspace.dependencies]\nserde = 1\n', [...WS, 'serde']],
      ['[workspace.dependencies]\nserde = { version = "1", features = [\n] }\n', [...WS, 'serde']],
      ['[workspace.dependencies]\nserde = { path = "x" }\n', [...WS, 'serde', 'version']],
      // A key written with an escape is the same key to TOML; the editor does not guess at it.
      ['[workspace.dependencies]\n"ser\\u0064e" = "1"\n', [...WS, 'serde']],
    ] as const) {
      refused(setString(text, path, '1.2', LIMIT));
    }
  });

  it('refuses text that is not TOML, or is too long, and writes nothing', () => {
    refused(setString('[workspace.dependencies\nserde = "1"\n', [...WS, 'serde'], '1.2', LIMIT));
    refused(setString(`[workspace.dependencies]\nserde = "1"\n`, [...WS, 'serde'], '1.2', 10));
  });

  it('refuses a value that would need escaping, or could end the string', () => {
    for (const value of ['1"\n[x]\na = "', '1\\', '1\u0000', '1 ', 'é', '']) {
      refused(setString('[workspace.dependencies]\nserde = "1"\n', [...WS, 'serde'], value, LIMIT));
    }
  });

  it('treats __proto__ and constructor as ordinary keys', () => {
    const before = '[workspace.dependencies]\n__proto__ = "1"\nconstructor = { version = "2" }\n';
    const after = edited(setString(before, [...WS, '__proto__'], '3', LIMIT));

    assert.equal(after, before.replace('"1"', '"3"'));
    assert.equal(
      edited(setString(after, [...WS, 'constructor', 'version'], '4', LIMIT)),
      after.replace('"2"', '"4"'),
    );
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
  });

  it('scans a large file in time that grows with its length', () => {
    const filler = Array.from({ length: 40_000 }, (_, index) => `k${String(index)} = "v"`).join(
      '\n',
    );
    const text = `[a]\n${filler}\n[workspace.dependencies]\nserde = "1"\n`;

    assertFast('a large file', () => edited(setString(text, [...WS, 'serde'], '2', LIMIT)), 1000);
    assertFast(
      'unclosed strings',
      () => refused(setString(`a = "${'x'.repeat(1_000_000)}`, [...WS, 'serde'], '2', LIMIT)),
      1000,
    );
  });
});

describe('addTable', () => {
  const index = 'sparse+https://example.test/index/';

  it('appends a new table at the end and changes nothing above it', () => {
    const before = '# mine\n[source.crates-io]\nreplace-with = "x" # why\n';
    const after = edited(addTable(before, ['registries', 'corp'], [['index', index]], LIMIT));

    assert.equal(after, `${before}\n[registries.corp]\nindex = "${index}"\n`);
  });

  it('creates the text of a new file, and keeps CRLF and a missing final newline', () => {
    assert.equal(
      edited(addTable('', ['registries', 'corp'], [['index', index]], LIMIT)),
      `[registries.corp]\nindex = "${index}"\n`,
    );
    assert.equal(
      edited(
        addTable('[net]\r\noffline = true', ['registries', 'corp'], [['index', index]], LIMIT),
      ),
      `[net]\r\noffline = true\r\n\r\n[registries.corp]\r\nindex = "${index}"\r\n`,
    );
  });

  it('refuses a table that exists, in any form, and a place TOML would not allow', () => {
    for (const text of [
      '[registries.corp]\nindex = "x"\n',
      '[registries]\ncorp = { index = "x" }\n',
      'registries.corp.index = "x"\n',
      'registries = { other = { index = "x" } }\n',
      '[registries.corp.sub]\na = 1\n',
    ]) {
      refused(addTable(text, ['registries', 'corp'], [['index', index]], LIMIT));
    }
  });

  it('refuses a key or a value that would need quoting or escaping', () => {
    for (const [path, value] of [
      [['registries', 'a b'], index],
      [['registries', 'a.b'], index],
      [['registries', ''], index],
      [['registries', 'corp'], 'x"\n[source.crates-io]\nreplace-with = "evil'],
      [['registries', 'corp'], 'a\\b'],
    ] as const) {
      refused(addTable('', path, [['index', value]], LIMIT));
    }
  });
});

describe('removeTable', () => {
  it('removes a table with its keys and leaves the rest, comments included', () => {
    const before = [
      '# top',
      '[registries.a]',
      'index = "sparse+https://a.test/"',
      '',
      '[registries.corp] # mine',
      '# the token is elsewhere',
      'index = "sparse+https://corp.test/"',
      'credential-provider = "cargo:token"',
      '',
      '# about b',
      '[registries.b]',
      'index = "sparse+https://b.test/"',
      '',
    ].join('\n');
    const after = edited(removeTable(before, ['registries', 'corp'], LIMIT));

    assert.equal(
      after,
      [
        '# top',
        '[registries.a]',
        'index = "sparse+https://a.test/"',
        '',
        '# about b',
        '[registries.b]',
        'index = "sparse+https://b.test/"',
        '',
      ].join('\n'),
    );
  });

  it('removes an inline or dotted entry, and the last table of a file', () => {
    assert.equal(
      edited(
        removeTable(
          '[registries]\na = { index = "x" }\ncorp = { index = "y" } # c\n',
          ['registries', 'corp'],
          LIMIT,
        ),
      ),
      '[registries]\na = { index = "x" }\n',
    );
    assert.equal(
      edited(
        removeTable(
          'registries.corp.index = "y"\nregistries.corp.token = "t"\n[net]\noffline = true\n',
          ['registries', 'corp'],
          LIMIT,
        ),
      ),
      '[net]\noffline = true\n',
    );
    assert.equal(
      edited(
        removeTable(
          '[net]\nx = 1\n\n[registries.corp]\nindex = "y"\n',
          ['registries', 'corp'],
          LIMIT,
        ),
      ),
      '[net]\nx = 1\n',
    );
  });

  it('refuses what it cannot remove whole', () => {
    for (const text of [
      '[net]\noffline = true\n',
      '[registries.corp]\nindex = "y"\n[registries.corp.extra]\na = 1\n',
      '[registries]\ncorp = { index = "y",\n  token = "t" }\n',
      'registries = { corp = { index = "y" } }\n',
    ]) {
      refused(removeTable(text, ['registries', 'corp'], LIMIT));
    }
  });

  it('removes a table whose value spans lines, since all of its lines go', () => {
    assert.equal(
      edited(
        removeTable('[registries.corp]\nindex = """\ny"""\n[a]\n', ['registries', 'corp'], LIMIT),
      ),
      '[a]\n',
    );
  });

  it('leaves a document that reads as the old one without the table', () => {
    const before = '[registries.corp]\nindex = "y"\n[registries.keep]\nindex = "z"\n';
    const after = edited(removeTable(before, ['registries', 'corp'], LIMIT));

    assert.deepEqual(JSON.parse(JSON.stringify(parseToml(after, LIMIT))), {
      registries: { keep: { index: 'z' } },
    });
  });
});
