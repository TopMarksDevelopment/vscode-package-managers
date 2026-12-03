import assert from 'node:assert/strict';

import type { GuardedProject } from '../extension/changeGuards';
import {
  canCreateLock,
  projectBlockReason,
  removeBlockReason,
  requirementBlockReason,
  withToolStatus,
} from '../extension/changeGuards';
import { discoverProjects } from '../extension/projects';
import type { DeclaredDependency } from '../extension/pyproject';
import { parsePyProject } from '../extension/pyproject';
import { NO_USER_CONFIGURATION } from '../extension/userConfig';
import type { ProjectSummary } from '../shared/model';
import { fixtureWorkspace, memoryFiles } from './support/files';

const READY: GuardedProject = {
  dynamicDependencies: false,
  hasProjectTable: true,
  lock: { kind: 'read', relativePath: 'uv.lock' },
  tool: 'uv',
};

const dependency = (overrides: Partial<DeclaredDependency> = {}): DeclaredDependency => ({
  extras: [],
  name: 'alpha',
  origin: 'index',
  requirement: '>=1',
  section: { kind: 'runtime' },
  syntax: 'pep440',
  table: 'project',
  ...overrides,
});

describe('whether anything in a project can be changed', () => {
  it('can, with a tool and a lock that was read', () => {
    assert.equal(projectBlockReason(READY), undefined);
    assert.equal(canCreateLock(READY), false);
  });

  it('cannot without a lock, and offers to create one, never over one that exists or was not read', () => {
    const none: GuardedProject = { ...READY, lock: { kind: 'none' } };
    const unread: GuardedProject = {
      ...READY,
      lock: { kind: 'unread', reason: 'it is lock version 7', relativePath: 'uv.lock' },
    };

    assert.match(
      projectBlockReason(none) ?? '',
      /^No uv\.lock: every uv command would create one/u,
    );
    assert.match(
      projectBlockReason({ ...none, tool: 'poetry' }) ?? '',
      /^No poetry\.lock: every Poetry command would create one.*Create poetry\.lock first/u,
    );
    assert.equal(canCreateLock(none), true);
    assert.match(
      projectBlockReason(unread) ?? '',
      /uv\.lock could not be read \(it is lock version 7\)/u,
    );
    assert.equal(canCreateLock(unread), false);
  });

  it('cannot when no one tool is shown, with the reason it was given', () => {
    const { tool: _tool, ...rest } = READY;
    const none: GuardedProject = { ...rest, toolReason: 'It shows signs of both uv and Poetry.' };

    assert.equal(
      projectBlockReason(none),
      'It shows signs of both uv and Poetry. Nothing is changed here.',
    );
    assert.equal(canCreateLock({ ...none, lock: { kind: 'none' } }), false);
  });

  it('cannot when only a build backend knows the dependencies, or uv has no table to write', () => {
    assert.match(
      projectBlockReason({ ...READY, dynamicDependencies: true }) ?? '',
      /runs no build backend/u,
    );
    assert.equal(
      canCreateLock({ ...READY, dynamicDependencies: true, lock: { kind: 'none' } }),
      false,
    );
    assert.match(
      projectBlockReason({ ...READY, hasProjectTable: false }) ?? '',
      /no \[project\] table/u,
    );
    assert.equal(
      projectBlockReason({ ...READY, hasProjectTable: false, tool: 'poetry' }),
      undefined,
    );
  });
});

describe('whether a declaration’s requirement can be written', () => {
  it('can, for a plain requirement in a table the tool writes', () => {
    assert.equal(requirementBlockReason('uv', dependency()), undefined);
    assert.equal(requirementBlockReason('poetry', dependency()), undefined);
    assert.equal(
      requirementBlockReason('poetry', dependency({ syntax: 'poetry', table: 'poetry' })),
      undefined,
    );
    assert.equal(
      requirementBlockReason(
        'uv',
        dependency({ section: { kind: 'group', name: 'dev' }, table: 'dependency-groups' }),
      ),
      undefined,
    );
    // An index the dependency is pinned to stays where it is declared (seen with both tools).
    assert.equal(requirementBlockReason('uv', dependency({ index: 'corp' })), undefined);
  });

  it('cannot where the tool would add a second line, or drop what else the line says', () => {
    assert.match(
      requirementBlockReason('uv', dependency({ marker: 'python_version < "3.11"' })) ?? '',
      /uv would add a second line/u,
    );
    assert.match(
      requirementBlockReason('uv', dependency({ extras: ['fast'] })) ?? '',
      /second line/u,
    );
    assert.match(
      requirementBlockReason('poetry', dependency({ extras: ['fast'] })) ?? '',
      /Poetry would drop them/u,
    );
    assert.match(
      requirementBlockReason(
        'poetry',
        dependency({ detailed: true, syntax: 'poetry', table: 'poetry' }),
      ) ?? '',
      /replace the table with a version alone/u,
    );
    assert.match(
      requirementBlockReason(
        'poetry',
        dependency({ detailed: true, multiple: true, table: 'poetry' }),
      ) ?? '',
      /several constraints/u,
    );
  });

  it('cannot for what is local, in an older table, or in a table of the other tool', () => {
    assert.match(
      requirementBlockReason('uv', dependency({ origin: 'path' })) ?? '',
      /no release to choose/u,
    );
    assert.match(
      requirementBlockReason('uv', dependency({ table: 'legacy' })) ?? '',
      /older dev-dependencies table/u,
    );
    assert.match(
      requirementBlockReason('uv', dependency({ table: 'poetry' })) ?? '',
      /Poetry’s own tables, which uv does not change/u,
    );
  });
});

describe('whether a declaration can be removed', () => {
  it('can with uv, from any table uv writes, also one with a marker or of a local package', () => {
    const marked = dependency({ marker: 'x' });

    assert.equal(removeBlockReason('uv', marked, [marked]), undefined);
    assert.equal(removeBlockReason('uv', dependency({ origin: 'path' }), []), undefined);
    assert.equal(
      removeBlockReason('uv', dependency({ section: { kind: 'optional', name: 'speed' } }), []),
      undefined,
    );
  });

  it('cannot with Poetry from an extra, nor from the dependencies while a group declares it too', () => {
    const runtime = dependency();
    const group = dependency({
      section: { kind: 'group', name: 'dev' },
      table: 'dependency-groups',
    });

    assert.match(
      removeBlockReason(
        'poetry',
        dependency({ section: { kind: 'optional', name: 'speed' } }),
        [],
      ) ?? '',
      /no command that removes a dependency from an extra/u,
    );
    assert.match(
      removeBlockReason('poetry', runtime, [runtime, group]) ?? '',
      /remove it from every group as well/u,
    );
    assert.equal(removeBlockReason('poetry', runtime, [runtime]), undefined);
    assert.equal(removeBlockReason('poetry', group, [runtime, group]), undefined);
  });

  it('cannot from an older table, or from Poetry’s own with uv', () => {
    assert.match(removeBlockReason('poetry', dependency({ table: 'legacy' }), []) ?? '', /older/u);
    assert.match(
      removeBlockReason('uv', dependency({ table: 'poetry' }), []) ?? '',
      /uv does not change/u,
    );
  });
});

describe('what discovery says of each project and declaration', () => {
  const find = (projects: readonly ProjectSummary[], name: string): ProjectSummary | undefined =>
    projects.find((project) => project.name === name);

  it('lets the fixture’s uv and Poetry projects be changed, and nothing else', async () => {
    const { projects } = await discoverProjects(fixtureWorkspace(), {
      trusted: true,
      user: NO_USER_CONFIGURATION,
    });

    assert.deepEqual(
      projects.map((project) => [project.name, project.changeBlockedReason === undefined]),
      [
        ['local-lib', false],
        ['poetry-app', true],
        ['poetry-legacy', true],
        // `tools` names a wheel by its address, so its whole uv workspace is refused.
        ['core', false],
        ['tools', false],
        ['vendored', false],
        ['root-app', false],
        // The workspace root above it has a [tool.uv] table, and it is not its root.
        ['standalone', false],
        ['pip-app/requirements-dev.txt', false],
        ['pip-app/requirements.txt', false],
        ['pip-app/requirements/base.txt', false],
      ],
    );
    assert.match(
      find(projects, 'standalone')?.changeBlockedReason ?? '',
      /^uv may read uv-workspace\/pyproject\.toml for this project/u,
    );
    assert.match(
      find(projects, 'pip-app/requirements.txt')?.changeBlockedReason ?? '',
      /never changed from here/u,
    );

    for (const name of ['core', 'tools', 'root-app']) {
      assert.match(
        find(projects, name)?.changeBlockedReason ?? '',
        /names a package by address .*, in uv-workspace\/packages\/tools\/pyproject\.toml\./u,
        name,
      );
    }
  });

  it('marks the declarations a tool would not rewrite or remove cleanly, as the tools were seen to behave', async () => {
    const { projects } = await discoverProjects(fixtureWorkspace(), {
      trusted: true,
      user: NO_USER_CONFIGURATION,
    });
    const blocked = (name: string): unknown =>
      find(projects, name)?.packages.map((entry) => [
        entry.name,
        entry.requirementBlockedReason === undefined,
        entry.removeBlockedReason === undefined,
      ]);

    assert.deepEqual(blocked('core'), [
      ['Beta_Pkg', false, true],
      ['delta', false, true],
      ['alpha', true, true],
      ['delta', true, true],
      ['alpha', true, true],
    ]);
    assert.deepEqual(blocked('poetry-legacy'), [
      ['alpha', true, true],
      ['beta-pkg', false, true],
      ['delta', false, true],
      ['local-lib', false, true],
      ['forked', false, true],
    ]);
    assert.deepEqual(blocked('poetry-app'), [
      ['alpha', true, false],
      ['beta-pkg', true, true],
      ['delta', true, false],
      ['alpha', true, true],
    ]);
  });

  it('offers a lock where a tool is shown and none is there', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'both/poetry.lock': '[metadata]\nlock-version = "2.1"\n',
        'both/pyproject.toml': '[project]\nname = "both"\n',
        'both/uv.lock': 'version = 1\n',
        'plain/pyproject.toml': '[project]\nname = "plain"\n',
        'poetry/pyproject.toml': '[project]\nname = "p"\n[tool.poetry]\n',
        'uv/pyproject.toml': '[project]\nname = "u"\n[tool.uv]\n',
        'ws/member/pyproject.toml': '[project]\nname = "m"\n',
        'ws/pyproject.toml': '[project]\nname = "w"\n[tool.uv.workspace]\nmembers = ["member"]\n',
      }),
      { trusted: true, user: NO_USER_CONFIGURATION },
    );

    assert.deepEqual(
      projects.map((project) => [project.name, project.canCreateLock ?? false]),
      [
        ['both', false],
        ['plain', false],
        ['p', true],
        ['u', true],
        ['m', true],
        ['w', true],
      ],
    );
  });

  it('reads a table entry of Poetry’s as one Poetry would replace', () => {
    const project = parsePyProject(
      '[tool.poetry.dependencies]\nplain = "^1"\ntable = { version = "^1" }\nlist = [{ version = "^1" }]\n',
    );

    assert.deepEqual(
      project.dependencies.map((entry) => [entry.name, entry.detailed ?? false]),
      [
        ['plain', false],
        ['table', true],
        ['list', true],
      ],
    );
  });
});

describe('a tool that was looked for and cannot be run', () => {
  const MISSING = { poetry: 'Poetry was not found on the PATH.' };

  it('blocks the projects that use it, and only those', () => {
    const projects = [
      { name: 'p', tool: 'poetry' as const },
      { name: 'u', tool: 'uv' as const },
      { name: 'none' },
    ];

    assert.deepEqual(withToolStatus(projects, MISSING), [
      { changeBlockedReason: MISSING.poetry, name: 'p', tool: 'poetry' },
      { name: 'u', tool: 'uv' },
      { name: 'none' },
    ]);
    assert.deepEqual(withToolStatus(projects, {}), projects);
  });

  it('offers no lock that the missing tool would have to create, and keeps a reason that is the project’s own', () => {
    const projects = [
      {
        canCreateLock: true as const,
        changeBlockedReason: 'No poetry.lock.',
        tool: 'poetry' as const,
      },
      { changeBlockedReason: 'Its dependencies are dynamic.', tool: 'poetry' as const },
    ];

    assert.deepEqual(withToolStatus(projects, MISSING), [
      { changeBlockedReason: MISSING.poetry, tool: 'poetry' },
      { changeBlockedReason: 'Its dependencies are dynamic.', tool: 'poetry' },
    ]);
  });
});
