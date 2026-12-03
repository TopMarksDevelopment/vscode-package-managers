import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parsePyProject } from '../extension/pyproject';
import { TomlReadError } from '../extension/toml';

const fixture = (folder: string): string =>
  readFileSync(path.join(__dirname, 'fixtures', 'workspace', folder, 'pyproject.toml'), 'utf8');

const rows = (text: string): string[] =>
  parsePyProject(text).dependencies.map(
    (entry) =>
      `${entry.section.kind}${entry.section.name ? `:${entry.section.name}` : ''} ${entry.name} ${entry.requirement ?? '-'} ${entry.origin} ${entry.table}`,
  );

describe('a pyproject.toml', () => {
  it('reads the standard tables: dependencies, extras and groups, past an include-group', () => {
    const project = parsePyProject(fixture('uv-workspace/packages/core'));

    assert.equal(project.name, 'core');
    assert.deepEqual(project.requiresPython, { syntax: 'pep440', text: '>=3.9' });
    assert.deepEqual(rows(fixture('uv-workspace/packages/core')), [
      'runtime Beta_Pkg ==0.1.0 index project',
      'runtime delta >=1.0 index project',
      'optional:speed alpha ==1.1.0 index project',
      'group:dev delta - index dependency-groups',
      'group:lint alpha - index dependency-groups',
    ]);
    assert.deepEqual(project.dependencies[0]?.extras, ['fast']);
    assert.equal(project.dependencies[1]?.marker, "python_version >= '3.9'");
    assert.deepEqual(project.extras, ['speed']);
    assert.deepEqual(project.groups, ['dev', 'lint']);
    assert.deepEqual(project.unreadable, []);
    assert.equal(project.hasUvTable, false);
  });

  it('reads a uv workspace root, its index and a dependency that is another member', () => {
    const project = parsePyProject(fixture('uv-workspace'));

    assert.deepEqual(project.uvWorkspace, {
      exclude: ['packages/skipped'],
      members: ['packages/*'],
      membersUnread: false,
    });
    assert.deepEqual(rows(fixture('uv-workspace')), [
      'runtime alpha >=1.0,<2 index project',
      'runtime core - workspace project',
    ]);
    assert.deepEqual(project.indexes, [
      {
        address: 'http://127.0.0.1:18700/simple/',
        default: true,
        explicit: false,
        name: 'scratch',
        tool: 'uv',
      },
    ]);
  });

  it('reads a direct reference and a folder as local, and one name under two markers twice', () => {
    assert.deepEqual(rows(fixture('uv-workspace/packages/tools')), [
      'runtime forked >=1.0 index project',
      'runtime forked >=2 index project',
      'runtime wheelfile - direct project',
      'runtime vendored - path project',
    ]);
  });

  it("reads Poetry's own tables: constraints, tables, a list of constraints, and not python", () => {
    const project = parsePyProject(fixture('poetry-legacy'));

    assert.equal(project.name, 'poetry-legacy');
    assert.deepEqual(project.requiresPython, { syntax: 'poetry', text: '^3.9' });
    assert.deepEqual(rows(fixture('poetry-legacy')), [
      'runtime alpha ^1.0 index poetry',
      'runtime beta-pkg 0.1.0 index poetry',
      'runtime delta ~1.0 index poetry',
      'runtime local-lib - path poetry',
      'group:dev forked - index poetry',
    ]);
    assert.equal(project.dependencies[1]?.optional, true);
    assert.equal(project.dependencies[2]?.index, 'scratch');
    assert.equal(project.dependencies[4]?.multiple, true);
    assert.deepEqual(project.groups, ['dev']);
    assert.equal(project.indexes[0]?.priority, 'primary');
    assert.equal(project.hasProjectTable, false);
    assert.equal(project.hasPoetryTable, true);
  });

  it('reads a Poetry project written in the standard tables, with its build backend', () => {
    const project = parsePyProject(fixture('poetry-app'));

    assert.equal(project.buildBackend, 'poetry.core.masonry.api');
    assert.deepEqual(rows(fixture('poetry-app')), [
      'runtime alpha >=1.0,<2 index project',
      'runtime beta-pkg ==0.1.0 index project',
      'optional:speed delta >=1.0 index project',
      'group:dev alpha >=1.0 index dependency-groups',
    ]);
  });

  it('reads the older dev-dependencies tables as a dev group nothing changes', () => {
    assert.deepEqual(
      rows(
        '[project]\nname = "a"\n[tool.uv]\ndev-dependencies = ["x>=1"]\n[tool.poetry.dev-dependencies]\ny = "^2"\n',
      ),
      ['group:dev x >=1 index legacy', 'group:dev y ^2 index legacy'],
    );
  });

  it('pins a dependency to the index tool.uv.sources names, however the name is spelled', () => {
    const project = parsePyProject(
      '[project]\nname = "a"\ndependencies = ["Torch_Vision>=1", "other", "both", "repo"]\n' +
        '[tool.uv.sources]\ntorch-vision = { index = "pytorch" }\n' +
        'both = [{ index = "a", marker = "x" }, { index = "b" }]\nrepo = { git = "https://user:pw@example.test/r" }\n',
    );

    assert.equal(project.dependencies[0]?.index, 'pytorch');
    assert.equal(project.dependencies[1]?.index, undefined);
    assert.equal(project.dependencies[2]?.index, undefined);
    assert.equal(project.dependencies[3]?.origin, 'git');
    assert.equal(JSON.stringify(project).includes('pw@'), false);
  });

  it('keeps a dependency pinned to an index whose name is not a name, without showing the name', () => {
    const project = parsePyProject(
      '[project]\nname = "a"\ndependencies = ["x"]\n[tool.uv.sources]\nx = { index = "https://user:hunter2@corp.example.test/simple" }\n' +
        '[tool.poetry.dependencies]\ny = { version = "1", source = "a b" }\n' +
        '[[tool.uv.index]]\nname = "https://user:hunter2@corp.example.test"\nurl = "https://corp.example.test/simple"\n' +
        '[[tool.poetry.source]]\nname = "../x"\nurl = "https://corp.example.test/simple"\n',
    );

    assert.deepEqual(
      project.dependencies.map((entry) => entry.index),
      ['(a name that is not shown)', '(a name that is not shown)'],
    );
    assert.deepEqual(
      project.indexes.map((entry) => entry.name),
      [undefined, undefined],
    );
    assert.equal(JSON.stringify(project.dependencies).includes('hunter2'), false);
  });

  it('says which fields only a build backend knows', () => {
    assert.deepEqual(
      parsePyProject('[project]\nname = "a"\ndynamic = ["version", "dependencies"]\n').dynamic,
      ['version', 'dependencies'],
    );
  });
});

describe('a hostile pyproject.toml', () => {
  it('names what it cannot read and lists the rest', () => {
    const project = parsePyProject(
      '[project]\nname = "a"\ndependencies = ["ok>=1", 7, "not a requirement", "bad[", { x = 1 }]\n' +
        '[project.optional-dependencies]\n"bad name" = ["skipped"]\nfine = "not-a-list"\n' +
        '[tool.poetry.dependencies]\n"not a name" = "1"\nbroken = "^^1"\nodd = 3\nlist = []\n',
    );

    assert.deepEqual(
      project.dependencies.map((entry) => entry.name),
      ['ok'],
    );
    assert.equal(project.unreadable.length, 9);
    assert.ok(project.unreadable.every((reason) => !reason.includes('not a requirement"')));
  });

  it('reads a key that is a property of every object as an ordinary key', () => {
    const project = parsePyProject(
      '[project]\nname = "a"\n[project.optional-dependencies]\nconstructor = ["x"]\n' +
        '[dependency-groups]\ntoString = ["y"]\n[tool.poetry.dependencies]\nvalueOf = "1"\n' +
        '[tool.uv.sources]\n__proto__ = { index = "evil" }\nconstructor = { index = "evil" }\n',
    );

    assert.deepEqual(
      project.dependencies.map((entry) => `${entry.section.name ?? ''}/${entry.name}`),
      ['constructor/x', 'toString/y', '/valueOf'],
    );
    assert.equal(
      project.dependencies.some((entry) => entry.index !== undefined),
      false,
    );
    assert.equal(({} as { index?: string }).index, undefined);
  });

  it('is not a project name when the name is not a package name', () => {
    assert.equal(parsePyProject('[project]\nname = "../../etc"\n').name, undefined);
    assert.equal(parsePyProject('[project]\nname = 7\n').name, undefined);
  });

  it('reads tables of the wrong type as absent', () => {
    const project = parsePyProject(
      'project = "x"\ntool = 3\ndependency-groups = []\n[build-system]\nbuild-backend = 9\n',
    );

    assert.equal(project.hasProjectTable, false);
    assert.deepEqual(project.dependencies, []);
    assert.equal(project.buildBackend, undefined);
  });

  it('reads only so many dependencies, groups and indexes', () => {
    const many = Array.from({ length: 3000 }, (_, index) => `"p${String(index)}"`).join(',');
    const groups = Array.from({ length: 300 }, (_, index) => `g${String(index)} = []`).join('\n');
    const indexes = '[[tool.uv.index]]\nurl = "https://example.test/simple"\n'.repeat(300);
    const project = parsePyProject(
      `[project]\nname = "a"\ndependencies = [${many}]\n[dependency-groups]\n${groups}\n${indexes}`,
    );

    assert.equal(project.dependencies.length, 2000);
    assert.equal(project.groups.length, 200);
    assert.equal(project.indexes.length, 200);
  });

  it('refuses text that is not TOML without quoting it, and text that is too long', () => {
    assert.throws(
      () => parsePyProject('[project]\nname = "a"\nurl = https://user:hunter2@example.test\n'),
      (error: unknown) =>
        error instanceof TomlReadError &&
        /line 3/u.test(error.message) &&
        !error.message.includes('hunter2'),
    );
    assert.throws(() => parsePyProject(' '.repeat(2 * 1024 * 1024 + 1)), /longer than/u);
  });

  it('reads a deep and a wide file without waiting', () => {
    const deep = `x = ${'['.repeat(900)}${']'.repeat(900)}\n`;
    const wide = `[project]\nname = "a"\ndependencies = [${'"a>=1,<2 ; x",'.repeat(20_000)}]\n`;
    const tables = '[[tool.poetry.source]]\nname = "s"\nurl = "u"\n'.repeat(20_000);

    assertFast(
      'reading a pyproject.toml',
      () => {
        for (const text of [deep, wide, tables]) {
          try {
            parsePyProject(text);
          } catch {
            // Refusing is as good as reading: what matters is that it does not take long.
          }
        }
      },
      2000,
    );
  });
});
