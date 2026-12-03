import assert from 'node:assert/strict';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  FileTransaction,
  readEditableText,
  writeRefusal,
} from '../../../../src/family/extension/fileWrites';
import { assertFast } from '../../../../src/family/test/support/timing';
import {
  hasNpmrcKey,
  MAX_NPMRC_CHARACTERS,
  removeNpmrcKey,
  setNpmrcValue,
} from '../extension/npmrcEdit';
import type { WorkspaceFiles } from '../extension/projects';
import {
  deleteRegistry,
  registryKey,
  saveRegistry,
  validateRegistryUrl,
  validateScope,
} from '../extension/registrySources';
import { linkOrSkip } from '../../../../src/family/test/support/links';

describe('npmrc edits', () => {
  it('reads a line in time that does not grow with the white space in it', () => {
    const spaced = `a${' '.repeat(30_000)}b\n`.repeat(10);

    assertFast('has', () => assert.equal(hasNpmrcKey(spaced, 'registry'), false));
    assertFast('set', () => setNpmrcValue(spaced, 'registry', 'https://r.test/'));
    assertFast('remove', () => assert.equal(removeNpmrcKey(spaced, 'registry').removed, false));
  });

  it('reads a key as everything before the first equals sign, without its white space', () => {
    for (const [line, key] of [
      ['registry=https://r.test/', 'registry'],
      ['  registry  =  https://r.test/', 'registry'],
      ['@corp:registry = x', '@corp:registry'],
      ['//host/:_authToken=a=b', '//host/:_authToken'],
      ['two words = x', 'two words'],
    ] as const) {
      assert.equal(hasNpmrcKey(line, key), true, line);
    }

    for (const line of ['=x', '; registry=x', '# registry=x', '[section]', 'registry', '   ']) {
      assert.equal(hasNpmrcKey(line, 'registry'), false, line);
    }
  });

  it('appends a key to an empty file and to one without a final newline', () => {
    assert.equal(setNpmrcValue('', 'registry', 'https://r.test/'), 'registry=https://r.test/\n');
    assert.equal(
      setNpmrcValue('a=1', 'registry', 'https://r.test/'),
      'a=1\nregistry=https://r.test/\n',
    );
  });

  it('replaces the line that wins and leaves everything else alone', () => {
    const before = [
      '; team settings',
      'registry = https://old.test/',
      '//old.test/:_authToken=${TOKEN}',
      '',
    ].join('\n');

    assert.equal(
      setNpmrcValue(before, 'registry', 'https://new.test/'),
      ['; team settings', 'registry=https://new.test/', '//old.test/:_authToken=${TOKEN}', ''].join(
        '\n',
      ),
    );
  });

  it('keeps Windows line endings', () => {
    assert.equal(
      setNpmrcValue('a=1\r\n', '@corp:registry', 'https://c.test/'),
      'a=1\r\n@corp:registry=https://c.test/\r\n',
    );
  });

  it('does not mistake a key that merely contains the name', () => {
    assert.equal(hasNpmrcKey('@corp:registry=https://c.test/', 'registry'), false);
    assert.equal(hasNpmrcKey('; registry=https://c.test/', 'registry'), false);
    assert.equal(hasNpmrcKey('registry=https://c.test/', 'registry'), true);
  });

  it('removes every line that sets the key, and nothing else', () => {
    const { removed, text } = removeNpmrcKey(
      'a=1\n@corp:registry=https://c.test/\nregistry=https://r.test/\n@corp:registry=x\n',
      '@corp:registry',
    );

    assert.equal(removed, true);
    assert.equal(text, 'a=1\nregistry=https://r.test/\n');
    assert.equal(removeNpmrcKey('a=1\n', 'registry').removed, false);
  });
});

describe('registry source validation', () => {
  it('names the key for a scope or the default registry', () => {
    assert.equal(registryKey('@corp'), '@corp:registry');
    assert.equal(registryKey(undefined), 'registry');
  });

  it('accepts an empty scope or a well-formed one', () => {
    assert.equal(validateScope(''), undefined);
    assert.equal(validateScope('@corp'), undefined);
    assert.ok(validateScope('corp'));
    assert.ok(validateScope('@Corp'));
    assert.ok(validateScope('@a/b'));
  });

  it('accepts HTTPS, and plain HTTP only to this machine', () => {
    assert.equal(validateRegistryUrl('https://registry.example.test/'), undefined);
    assert.equal(validateRegistryUrl('http://localhost:4873/'), undefined);
    assert.match(validateRegistryUrl('http://registry.example.test/') ?? '', /https/u);
  });

  it('rejects an address with credentials in it, or that is not a URL', () => {
    assert.ok(validateRegistryUrl('https://user:secret@registry.example.test/'));
    assert.ok(validateRegistryUrl('registry.example.test'));
    assert.ok(validateRegistryUrl('file:///etc/passwd'));
  });
});

function memory(
  initial: Record<string, string>,
  dirty = false,
  links: readonly string[] = [],
  outside: readonly string[] = [],
): { readonly files: WorkspaceFiles; readonly store: Record<string, string> } {
  const store = { ...initial };
  const files = {
    displayPath: (location: string) => location.replace('/repo/', ''),
    hasUnsavedChanges: () => dirty,
    readEditableText: (location: string) => Promise.resolve(store[location]),
    readText: (location: string) => Promise.resolve(store[location]),
    // The family writer's refusals, in its order and words.
    writeRefusal: (location: string) =>
      Promise.resolve(
        links.includes(location)
          ? '.npmrc is a symbolic link, so nothing is written to it. Edit the file it points at.'
          : outside.includes(location)
            ? '.npmrc is not inside a workspace folder once links are followed, so this view does not write it.'
            : dirty
              ? '.npmrc has unsaved changes. Save or revert them first.'
              : undefined,
      ),
    writeText: (location: string, text: string) => {
      store[location] = text;
      return Promise.resolve();
    },
  } as unknown as WorkspaceFiles;

  return { files, store };
}

describe('saving and deleting registries', () => {
  const target = '/repo/.npmrc';

  it('creates the file when it does not exist, with the trailing slash npm writes', async () => {
    const { files, store } = memory({});

    await saveRegistry(files, target, '@corp:registry', 'https://corp.example.test/npm');

    assert.equal(store[target], '@corp:registry=https://corp.example.test/npm/\n');
  });

  it('refuses a file with unsaved editor changes and writes nothing', async () => {
    const { files, store } = memory({ [target]: 'a=1\n' }, true);

    await assert.rejects(saveRegistry(files, target, 'registry', 'https://r.test'), /unsaved/u);
    await assert.rejects(deleteRegistry(files, target, 'registry'), /unsaved/u);
    assert.equal(store[target], 'a=1\n');
  });

  it('writes nothing through a link, which would write to what it points at', async () => {
    const { files, store } = memory({ [target]: 'a=1\n' }, false, [target]);

    await assert.rejects(
      saveRegistry(files, target, 'registry', 'https://r.test'),
      /symbolic link/u,
    );
    await assert.rejects(deleteRegistry(files, target, 'registry'), /symbolic link/u);
    assert.equal(store[target], 'a=1\n');
  });

  it('writes nothing when the folder it is in is outside the workspace once links are followed', async () => {
    const { files, store } = memory({ [target]: 'a=1\n' }, false, [], [target]);

    await assert.rejects(
      saveRegistry(files, target, 'registry', 'https://r.test'),
      /not inside a workspace folder once links are followed/u,
    );
    await assert.rejects(
      deleteRegistry(files, target, 'registry'),
      /not inside a workspace folder once links are followed/u,
    );
    assert.equal(store[target], 'a=1\n');
  });

  it('deletes a registry and leaves credentials for its host in place', async () => {
    const { files, store } = memory({
      [target]: '@corp:registry=https://c.test/\n//c.test/:_authToken=${TOKEN}\n',
    });

    assert.equal(await deleteRegistry(files, target, '@corp:registry'), true);
    assert.equal(store[target], '//c.test/:_authToken=${TOKEN}\n');
    assert.equal(await deleteRegistry(files, target, '@corp:registry'), false);
  });
});

describe('writing .npmrc on a real disk', () => {
  let root: string;
  let workspace: string;
  let outside: string;

  /**
   * The file access the extension host uses, on file paths instead of URIs: the family writer's
   * checks and writes. `afterChecks` runs once the checks have passed, before the write.
   */
  const disk = (afterChecks: () => void = () => undefined): WorkspaceFiles =>
    ({
      displayPath: (location: string) => path.relative(workspace, location),
      hasUnsavedChanges: () => false,
      readEditableText,
      readText: (location: string) => readFile(location, 'utf8').catch(() => undefined),
      writeRefusal: async (location: string) => {
        const refusal = await writeRefusal(location, [workspace], () => false);
        afterChecks();
        return refusal;
      },
      writeText: (location: string, text: string) => new FileTransaction().write(location, text),
    }) as unknown as WorkspaceFiles;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'top-marks-npmrc-'));
    workspace = path.join(root, 'ws');
    outside = path.join(root, 'home');
    mkdirSync(workspace);
    mkdirSync(outside);
    // A junction, which Windows lets any user make; elsewhere the type is ignored.
    symlinkSync(outside, path.join(workspace, 'linked'), 'junction');
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it('writes nothing outside the workspace through a folder that is a link', async () => {
    const target = path.join(workspace, 'linked', '.npmrc');

    await assert.rejects(
      saveRegistry(disk(), target, 'registry', 'https://r.test'),
      /\.npmrc is not inside a workspace folder once links are followed/u,
    );
    assert.equal(existsSync(path.join(outside, '.npmrc')), false);
  });

  it('still writes a .npmrc in the workspace folder itself', async () => {
    const target = path.join(workspace, '.npmrc');

    await saveRegistry(disk(), target, 'registry', 'https://r.test');

    assert.equal(readFileSync(target, 'utf8'), 'registry=https://r.test/\n');
  });

  it('changes only the one line of a normal file on Add and Remove, keeping line endings and mode', async () => {
    const target = path.join(workspace, '.npmrc');
    const before = '# kept\r\n//c.test/:_authToken=PLANTED-S3CR3T\r\nsave-exact=true\r\n';
    writeFileSync(target, before, { mode: 0o600 });

    await saveRegistry(disk(), target, '@corp:registry', 'https://c.test/npm');
    assert.equal(readFileSync(target, 'utf8'), `${before}@corp:registry=https://c.test/npm/\r\n`);
    assert.equal(await deleteRegistry(disk(), target, '@corp:registry'), true);

    assert.equal(readFileSync(target, 'utf8'), before);

    if (process.platform !== 'win32') {
      assert.equal(statSync(target).mode & 0o777, 0o600, 'a file holding a token stays private');
    }
  });

  it('refuses an .npmrc that is not UTF-8, on Add and on Remove, rather than rewrite its bytes', async () => {
    const target = path.join(workspace, '.npmrc');

    for (const before of [
      Buffer.concat([
        Buffer.from('//c.test/:_authToken=PLANTED\n# caf'),
        Buffer.from([0xe9, 0x0a]),
      ]),
      Buffer.from('\ufeffregistry=https://old.test/\n', 'utf16le'),
    ]) {
      writeFileSync(target, before);

      await assert.rejects(
        saveRegistry(disk(), target, 'registry', 'https://r.test'),
        /\.npmrc is not UTF-8/u,
      );
      await assert.rejects(deleteRegistry(disk(), target, 'registry'), /\.npmrc is not UTF-8/u);
      assert.deepEqual(readFileSync(target), before);
    }
  });

  it('refuses an .npmrc it cannot read whole, rather than replace it with one line', async () => {
    const target = path.join(workspace, '.npmrc');
    const before = `//c.test/:_authToken=PLANTED\n${'#'.repeat(MAX_NPMRC_CHARACTERS)}\n`;
    writeFileSync(target, before);

    await assert.rejects(saveRegistry(disk(), target, 'registry', 'https://r.test'), /too large/u);
    await assert.rejects(deleteRegistry(disk(), target, 'registry'), /too large/u);
    assert.equal(readFileSync(target, 'utf8'), before);
  });

  it('keeps a byte-order mark, and reads the key on the line it starts', async () => {
    const target = path.join(workspace, '.npmrc');
    writeFileSync(target, '\ufeffregistry=https://old.test/\n# kept\n');

    await saveRegistry(disk(), target, 'registry', 'https://r.test');
    assert.equal(readFileSync(target, 'utf8'), '\ufeffregistry=https://r.test/\n# kept\n');
    assert.equal(await deleteRegistry(disk(), target, 'registry'), true);
    assert.equal(readFileSync(target, 'utf8'), '\ufeff# kept\n');
  });

  it('refuses an .npmrc that is itself a link, on Add and on Remove', async function () {
    const victim = path.join(outside, '.npmrc');
    const target = path.join(workspace, '.npmrc');
    writeFileSync(victim, 'registry=https://mine.test/\n');
    linkOrSkip(this, victim, target);

    await assert.rejects(
      saveRegistry(disk(), target, 'registry', 'https://r.test'),
      /\.npmrc is a symbolic link/u,
    );
    await assert.rejects(deleteRegistry(disk(), target, 'registry'), /\.npmrc is a symbolic link/u);
    assert.equal(readFileSync(victim, 'utf8'), 'registry=https://mine.test/\n');
  });

  it('refuses an .npmrc swapped for a link after the checks, on Add and on Remove, and leaves what it points at alone', async function () {
    const victim = path.join(outside, '.npmrc');
    const target = path.join(workspace, '.npmrc');
    writeFileSync(victim, 'registry=https://mine.test/\n');
    const swap = (): void => {
      rmSync(target, { force: true });
      linkOrSkip(this, victim, target);
    };

    // The writer keeps a copy before it writes, and a link is not read for it, so the change stops
    // with nothing written. A link swapped in after that copy is replaced by the rename instead
    // (the family writer's own test).
    writeFileSync(target, 'a=1\n');
    await assert.rejects(
      saveRegistry(disk(swap), target, 'registry', 'https://r.test'),
      /symbolic link/u,
    );
    assert.equal(readFileSync(victim, 'utf8'), 'registry=https://mine.test/\n');
    assert.ok(lstatSync(target).isSymbolicLink(), 'nothing was written in its place');

    rmSync(target);
    writeFileSync(target, 'registry=https://r.test/\n');
    await assert.rejects(deleteRegistry(disk(swap), target, 'registry'), /symbolic link/u);
    assert.equal(readFileSync(victim, 'utf8'), 'registry=https://mine.test/\n');
  });
});
