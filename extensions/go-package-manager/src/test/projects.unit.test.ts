import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { discoverProjects, localFolders } from '../extension/projects';
import { DiskFiles, memoryFiles } from './support/files';

const SUM_ALPHA = [
  'example.test/alpha v1.2.0 h1:AAAA=',
  'example.test/alpha v1.2.0/go.mod h1:BBBB=',
].join('\n');

describe('discoverProjects', () => {
  it('lists the direct requirements of a module, and counts the indirect ones it does not list', async () => {
    const { projects, warnings } = await discoverProjects(
      memoryFiles({
        'go.mod': [
          'module example.test/app',
          '',
          'go 1.22.0',
          '',
          'require (',
          '\texample.test/alpha v1.2.0',
          '\texample.test/beta v0.1.0 // indirect',
          '\texample.test/gamma v1.0.0-rc.1',
          ')',
        ].join('\n'),
        'go.sum': SUM_ALPHA,
      }),
    );

    assert.deepEqual(warnings, []);
    assert.equal(projects.length, 1);

    const [project] = projects;

    assert.equal(project?.name, 'example.test/app');
    assert.equal(project?.goVersion, '1.22.0');
    assert.equal(project?.indirectCount, 1);
    assert.deepEqual(
      project?.packages.map((item) => [item.path, item.baseline, item.checksum]),
      [
        ['example.test/alpha', 'v1.2.0', 'recorded'],
        ['example.test/gamma', 'v1.0.0-rc.1', 'missing'],
      ],
    );
    assert.deepEqual(project?.lock, { kind: 'read', relativePath: 'go.sum' });
    assert.ok(project?.notes.some((note) => note.includes('1 indirect requirement')));
  });

  it('says there is no lock, and reads no hashes, when there is no go.sum', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({ 'go.mod': 'module example.test/app\nrequire example.test/alpha v1.2.0\n' }),
    );

    assert.deepEqual(projects[0]?.lock, { kind: 'none' });
    assert.equal(projects[0]?.packages[0]?.checksum, 'unknown');
  });

  it('offers Create go.sum, and refuses changes with the reason, where requirements have no go.sum', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'a/go.mod': 'module example.test/a\nrequire example.test/alpha v1.2.0\n',
        'b/go.mod': 'module example.test/b\n',
        'c/go.mod': 'module example.test/c\nrequire example.test/alpha v1.2.0\n',
        'c/go.sum': SUM_ALPHA,
        'd/go.mod': 'module example.test/d\nrequire example.test/alpha v1.2.0\n',
        'd/vendor/modules.txt': '# example.test/alpha v1.2.0\n',
      }),
    );
    const by = (name: string) =>
      projects.find((project) => project.name === `example.test/${name}`);

    assert.equal(by('a')?.canCreateLock, true);
    assert.match(by('a')?.changeBlockedReason ?? '', /No go\.sum/u);
    assert.equal(by('b')?.canCreateLock, false, 'no requirements, so nothing to record');
    assert.equal(by('b')?.changeBlockedReason, undefined);
    assert.equal(by('c')?.canCreateLock, false);
    assert.equal(by('c')?.changeBlockedReason, undefined);
    assert.equal(by('d')?.canCreateLock, false);
    assert.match(by('d')?.changeBlockedReason ?? '', /vendor/u);
  });

  it('keeps each go.mod as read, indirect requirements and toolchain included, for the host only', async () => {
    const { mods, projects } = await discoverProjects(
      memoryFiles({
        'go.mod':
          'module example.test/app\n\ngo 1.22.0\n\ntoolchain go1.22.5\n\nrequire (\n\texample.test/alpha v1.2.0\n\texample.test/beta v0.1.0 // indirect\n)\n',
        'go.sum': SUM_ALPHA,
      }),
    );
    const mod = mods.get(projects[0]?.uri ?? '');

    assert.equal(mod?.toolchain, 'go1.22.5');
    assert.deepEqual(
      mod?.requires.map((item) => [item.path, item.indirect]),
      [
        ['example.test/alpha', false],
        ['example.test/beta', true],
      ],
    );
    assert.doesNotMatch(JSON.stringify(projects), /go1\.22\.5/u);
  });

  it('says why a go.sum could not be read and reads no hashes from it', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'go.mod': 'module example.test/app\nrequire example.test/alpha v1.2.0\n',
        'go.sum': 'x'.repeat(17_000_000),
      }),
    );

    assert.equal(projects[0]?.lock.kind, 'unread');
    assert.equal(projects[0]?.packages[0]?.checksum, 'unknown');
  });

  it('keeps the highest of a module required twice, and says so', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'go.mod':
          'module example.test/app\nrequire example.test/alpha v1.0.0\nrequire example.test/alpha v1.2.0\n',
      }),
    );

    assert.deepEqual(
      projects[0]?.packages.map((item) => [item.baseline, item.note]),
      [['v1.2.0', 'go.mod requires this module more than once; the highest is used.']],
    );
  });

  it('marks a pseudo-version as a commit, and a replaced module without saying where it goes', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'go.mod': [
          'module example.test/app',
          'require example.test/one v0.0.0-20240102030405-abcdef123456',
          'require example.test/two v1.0.0',
          'require example.test/three v1.0.0',
          'require example.test/four v1.0.0',
          'replace example.test/two => ../SECRET-FOLDER/two',
          'replace example.test/three v1.0.0 => example.test/other v1.1.0',
          'replace example.test/four v0.9.0 => ./not-this-version',
        ].join('\n'),
      }),
    );
    const byPath = new Map(projects[0]?.packages.map((item) => [item.path, item]));

    assert.equal(byPath.get('example.test/one')?.pseudo, true);
    assert.match(byPath.get('example.test/one')?.note ?? '', /commit/u);
    assert.equal(byPath.get('example.test/two')?.replaced, 'folder');
    assert.equal(byPath.get('example.test/three')?.replaced, 'module');
    assert.equal(byPath.get('example.test/four')?.replaced, undefined);
    assert.ok(!JSON.stringify(projects).includes('SECRET-FOLDER'));
    assert.ok(!JSON.stringify(projects).includes('not-this-version'));
  });

  it('sorts projects by path, and finds a module in a folder', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'b/go.mod': 'module example.test/b\n',
        'a/go.mod': 'module example.test/a\n',
        'a/vendor/x/go.mod': 'module example.test/vendored\n',
        'a/node_modules/y/go.mod': 'module example.test/y\n',
        'a/testdata/go.mod': 'module example.test/t\n',
      }),
    );

    assert.deepEqual(
      projects.map((project) => project.relativePath),
      ['a/go.mod', 'b/go.mod'],
    );
  });

  it('notes a vendor/modules.txt, which Go builds from', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'go.mod': 'module example.test/app\n',
        'vendor/modules.txt': '# example.test/x v1.0.0\n',
      }),
    );

    assert.equal(projects[0]?.vendored, true);
    assert.ok(projects[0]?.notes.some((note) => note.includes('vendor')));
  });

  it('warns for a go.mod that is not one and lists the others', async () => {
    const { projects, warnings } = await discoverProjects(
      memoryFiles({
        'bad/go.mod': 'module example.test/bad\nrequire example.test/a v1\n',
        'good/go.mod': 'module example.test/good\n',
      }),
    );

    assert.deepEqual(
      projects.map((project) => project.name),
      ['example.test/good'],
    );
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /bad\/go\.mod is not a valid go\.mod: line 2/u);
  });

  it('names directives it does not read', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({ 'go.mod': 'module example.test/app\nfuture thing\n' }),
    );

    assert.ok(projects[0]?.notes.some((note) => note.includes('future')));
  });

  describe('a go.work', () => {
    const files = {
      'go.work': 'go 1.22\nuse (\n\t./a\n\t./b\n)\n',
      'a/go.mod': 'module example.test/a\nrequire example.test/alpha v1.0.0\n',
      'b/go.mod': 'module example.test/b\nrequire example.test/alpha v1.2.0\n',
    };

    it('makes its modules members, and says the workspace builds the higher version', async () => {
      const { projects, warnings } = await discoverProjects(memoryFiles(files));

      assert.deepEqual(warnings, []);
      assert.deepEqual(
        projects.map((project) => [project.name, project.workspace?.name]),
        [
          ['example.test/a', 'ws (go.work)'],
          ['example.test/b', 'ws (go.work)'],
        ],
      );
      assert.match(projects[0]?.packages[0]?.note ?? '', /v1\.2\.0.*example\.test\/b/u);
      assert.equal(projects[1]?.packages[0]?.note, undefined);
    });

    it('takes the lock from go.work.sum when a member has no go.sum of its own', async () => {
      const { projects } = await discoverProjects(
        memoryFiles({
          ...files,
          'go.work.sum':
            'example.test/alpha v1.0.0 h1:AAAA=\nexample.test/alpha v1.0.0/go.mod h1:BBBB=\n',
        }),
      );

      assert.deepEqual(projects[0]?.lock, { kind: 'read', relativePath: 'go.work.sum' });
      assert.equal(projects[0]?.packages[0]?.checksum, 'recorded');
    });

    it('opens nothing a use names outside the workspace, whatever it says', async () => {
      const memory = memoryFiles({
        'go.work':
          'use (\n\t/etc\n\t../../..\n\t./a/../../../x\n\tC:\\Windows\n\t.\\..\\up\n\t./missing\n\t./a\n)\n',
        'a/go.mod': 'module example.test/a\n',
      });
      const { projects, warnings } = await discoverProjects(memory);

      assert.deepEqual(
        projects.map((project) => project.name),
        ['example.test/a'],
      );
      assert.equal(warnings.filter((warning) => warning.includes('outside')).length, 5);
      assert.equal(warnings.filter((warning) => warning.includes('no go.mod')).length, 1);
      assert.ok(
        memory.reads.every((location) => location.startsWith('/ws/')),
        memory.reads.join(' '),
      );
      assert.ok(!memory.reads.some((location) => location.includes('/etc')));
    });

    it('warns for a go.work that is not one, and lists its modules on their own', async () => {
      const { projects, warnings } = await discoverProjects(
        memoryFiles({ ...files, 'go.work': 'use (\n./a\n' }),
      );

      assert.equal(projects.length, 2);
      assert.equal(projects[0]?.workspace, undefined);
      assert.match(warnings[0] ?? '', /go\.work is not a valid go\.work/u);
    });
  });

  describe('in a very large workspace', () => {
    const modules = (count: number): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => {
          const id = String(index).padStart(4, '0');
          return [`m${id}/go.mod`, `module example.test/m${id}\n`];
        }),
      );

    it('reads no more than its cap of go.mod files, the first by path, and says so', async () => {
      const { projects, warnings } = await discoverProjects(memoryFiles(modules(MAX_PROJECTS + 1)));

      assert.equal(projects.length, MAX_PROJECTS);
      assert.equal(
        projects.at(-1)?.relativePath,
        `m${String(MAX_PROJECTS - 1).padStart(4, '0')}/go.mod`,
      );
      assert.deepEqual(warnings, [
        'The workspace has more than 1000 go.mod files; only the first 1000 are read.',
      ]);
    });

    it('says nothing about the cap when the workspace is within it', async () => {
      const { projects, warnings } = await discoverProjects(memoryFiles(modules(MAX_PROJECTS)));

      assert.equal(projects.length, MAX_PROJECTS);
      assert.deepEqual(warnings, []);
    });
  });

  it('reads a hostile module without trouble', async () => {
    const requires = Array.from(
      { length: 4000 },
      (_, index) => `\texample.test/m${String(index)} v1.0.${String(index % 100)}`,
    );
    const { projects } = await discoverProjects(
      memoryFiles({
        'go.mod': `module __proto__\nrequire (\n${requires.join('\n')}\n\t__proto__.test/x v1.0.0\n\tconstructor.test/y v1.0.0\n)\n`,
      }),
    );

    assert.equal(projects[0]?.name, '__proto__');
    assert.equal(projects[0]?.packages.length, 4002);
    assert.equal(Object.getPrototypeOf({}), Object.prototype);
  });
});

describe('localFolders', () => {
  const folder = (scheme: string, fsPath: string, text: string) => ({
    uri: { fsPath, scheme, toString: () => text },
  });

  it('keeps only the workspace folders on this disk, so x-any:/ is not taken for the root', () => {
    assert.deepEqual(
      localFolders([
        folder('file', '/ws', 'file:///ws'),
        folder('x-any', '/', 'x-any:/'),
        folder('vscode-remote', '/home/me', 'vscode-remote://ssh/home/me'),
      ]),
      ['file:///ws'],
    );
    assert.deepEqual(localFolders(undefined), []);
  });
});

// go.mod is read line by line, so one cut short at its bound read as a whole, smaller one.
describe('a go.mod over its bound in bytes, though not in characters', () => {
  it('is refused, from disk, rather than read cut short', async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'go-wide-'));

    try {
      writeFileSync(
        path.join(folder, 'go.mod'),
        `module example.test/app\n\ngo 1.22.0\n${`// ${'€'.repeat(1000)}\n`.repeat(700)}require example.test/alpha v1.2.0\n`,
      );

      const { projects, warnings } = await discoverProjects(new DiskFiles(folder));

      assert.equal(projects.length, 0);
      assert.match(warnings.join('\n'), /longer than \d+ characters/u);
    } finally {
      rmSync(folder, { force: true, recursive: true });
    }
  });
});
