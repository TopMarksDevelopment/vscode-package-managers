import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseAuditToml, readAuditIgnores } from '../extension/auditIgnore';
import { posixPath } from './support/files';

const files = (contents: Readonly<Record<string, string>>) => ({
  readText: (location: string) => Promise.resolve(contents[posixPath(location)]),
});

const options = (contents: Readonly<Record<string, string>>, trusted = true) => ({
  cargoHome: '/home/someone/.cargo',
  files: files(contents),
  // The reader builds paths with the host's `path`, so on Windows a label starts `\ws\`.
  relative: (location: string) => posixPath(location).replace(/^\/ws\//u, ''),
  trusted,
  workspaceFolders: ['/ws'],
});

describe('readAuditIgnores', () => {
  it('reads [advisories] ignore from the workspace root’s .cargo/audit.toml, and only that one', async () => {
    const both = {
      '/ws/.cargo/audit.toml': '[advisories]\nignore = ["RUSTSEC-2021-0003"] # reviewed\n',
      '/home/someone/.cargo/audit.toml': '[advisories]\nignore = ["GHSA-43w2-9j62-hq99"]\n',
    };
    const result = await readAuditIgnores(options(both), '/ws');

    assert.deepEqual([...result.ignored.entries()], [['RUSTSEC-2021-0003', '.cargo/audit.toml']]);
    assert.deepEqual(result.warnings, []);
  });

  it('counts a folder whose name begins `..` as inside the workspace, so it waits for trust', async () => {
    const result = await readAuditIgnores(
      options(
        { '/ws/..app/.cargo/audit.toml': '[advisories]\nignore = ["RUSTSEC-2021-0003"]\n' },
        false,
      ),
      '/ws/..app',
    );

    assert.equal(result.ignored.size, 0, 'the workspace’s own list is not applied before trust');
    assert.match(result.warnings.join('\n'), /ignored until the workspace is trusted/u);
  });

  it('reads the user’s own audit.toml only when the workspace has none', async () => {
    const result = await readAuditIgnores(
      options({
        '/home/someone/.cargo/audit.toml': '[advisories]\nignore = ["GHSA-43w2-9j62-hq99"]\n',
      }),
      '/ws',
    );

    assert.deepEqual(
      [...result.ignored.entries()],
      [['GHSA-43w2-9j62-hq99', 'your own audit.toml']],
    );
  });

  it('ignores nothing while the workspace’s own file cannot be used, not even the user’s', async () => {
    for (const workspaceFile of [
      '[advisories\n',
      '[advisories]\nignore = ["RUSTSEC-2021-0003"]\n',
    ]) {
      const result = await readAuditIgnores(
        options(
          {
            '/ws/.cargo/audit.toml': workspaceFile,
            '/home/someone/.cargo/audit.toml': '[advisories]\nignore = ["GHSA-43w2-9j62-hq99"]\n',
          },
          workspaceFile.includes('ignore') ? false : true,
        ),
        '/ws',
      );

      assert.equal(result.ignored.size, 0, workspaceFile);
      assert.equal(result.warnings.length, 1, workspaceFile);
    }
  });

  it('ignores nothing when the workspace’s file is there and cannot be read, not even the user’s', async () => {
    const result = await readAuditIgnores(
      {
        ...options({
          '/home/someone/.cargo/audit.toml': '[advisories]\nignore = ["RUSTSEC-2021-0003"]\n',
        }),
        files: {
          readText: (location: string) =>
            posixPath(location) === '/ws/.cargo/audit.toml'
              ? Promise.reject(new Error('it is a folder'))
              : files({
                  '/home/someone/.cargo/audit.toml':
                    '[advisories]\nignore = ["RUSTSEC-2021-0003"]\n',
                }).readText(location),
        },
      },
      '/ws',
    );

    assert.equal(result.ignored.size, 0);
    assert.deepEqual(result.warnings, [
      '.cargo/audit.toml was not read: it could not be (it is a folder).',
    ]);
  });

  it('ignores a workspace’s file until the workspace is trusted, and says so', async () => {
    const result = await readAuditIgnores(
      options({ '/ws/.cargo/audit.toml': '[advisories]\nignore = ["RUSTSEC-2021-0003"]\n' }, false),
      '/ws',
    );

    assert.equal(result.ignored.size, 0);
    assert.match(result.warnings.join(' '), /ignored until the workspace is trusted/u);
  });

  it('keeps only ids that look like advisory ids, and says when something was not read', async () => {
    const result = await readAuditIgnores(
      options({
        '/ws/.cargo/audit.toml': [
          '[advisories]',
          'ignore = [',
          '  "RUSTSEC-2020-0071",',
          '  "__proto__",',
          '  "https://user:secret@example.test/",',
          '  "RUSTSEC-2020-0071 extra",',
          '  "",',
          '  42,',
          '  { id = "x" },',
          ']',
        ].join('\n'),
      }),
      '/ws',
    );

    assert.deepEqual([...result.ignored.keys()], ['RUSTSEC-2020-0071']);
    assert.match(result.warnings.join(' '), /6 entries .* not advisory ids/u);
    assert.doesNotMatch(result.warnings.join(' '), /secret/u);
  });

  it('reads nothing from a file that is not TOML or where ignore is not a list, and says so', async () => {
    for (const text of [
      '[advisories\nignore = ["RUSTSEC-2020-0071"]',
      '[advisories]\nignore = "RUSTSEC-2020-0071"\n',
      'advisories = 1\n',
    ]) {
      const result = await readAuditIgnores(options({ '/ws/.cargo/audit.toml': text }), '/ws');

      assert.equal(result.ignored.size, 0, text);
      assert.equal(result.warnings.length, 1, text);
    }
  });

  it('says nothing when there is no audit.toml, or it ignores nothing', async () => {
    for (const contents of [{}, { '/ws/.cargo/audit.toml': '[database]\nfetch = false\n' }]) {
      const result = await readAuditIgnores(options(contents), '/ws');

      assert.equal(result.ignored.size, 0);
      assert.deepEqual(result.warnings, []);
    }
  });

  it('reads at most 1,000 ids, quickly', () => {
    const ids = Array.from(
      { length: 5000 },
      (_, index) => `"RUSTSEC-2020-${String(index).padStart(4, '0')}"`,
    );
    const text = `[advisories]\nignore = [${ids.join(',')}]\n`;
    let result: ReturnType<typeof parseAuditToml> | undefined;

    assertFast('many ids', () => (result = parseAuditToml(text)), 500);
    assert.ok(result && 'ids' in result);
    assert.equal(result.ids.length, 1000);
    assert.equal(result.truncated, true);
  });
});
