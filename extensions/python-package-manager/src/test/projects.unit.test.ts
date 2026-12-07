import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { MAX_PROJECTS } from '../../../../src/family/extension/projectCap';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import type { ProjectSummary } from '../shared/model';
import { SOURCE_UNREAD, UV_INDEX_UNREAD } from '../extension/changeGuards';
import { discoverProjects } from '../extension/projects';
import { TrustedHosts } from '../extension/ownSettings';
import { NO_USER_CONFIGURATION } from '../extension/userConfig';
import { windowsTrimmedPattern } from '../extension/memberPatterns';
import { UV_CONFIG_UNREAD } from '../extension/uvConfig';
import { DiskFiles, fixtureWorkspace, memoryFiles, UNREADABLE } from './support/files';

const TRUSTED = { trusted: true, user: NO_USER_CONFIGURATION };
const UNTRUSTED = { trusted: false, user: NO_USER_CONFIGURATION };

/** Said of a project whose Poetry sources this view could not all read: nothing is changed in it. */
const UNREAD = 'a source this view could not read';

/**
 * The names a Poetry project's own files give an unlisted host, and `UNREAD` when it is refused for
 * a source it could not read; undefined when neither.
 */
const outsideOf = (project: ProjectSummary | undefined): readonly string[] | undefined => {
  const names = [
    ...(project?.sourcesOutsideTrustedHosts ?? []),
    ...(project?.changeBlockedReason === SOURCE_UNREAD ? [UNREAD] : []),
  ];

  return names.length > 0 ? names : undefined;
};

const rows = (project: ProjectSummary | undefined): string[] =>
  (project?.packages ?? []).map(
    (entry) =>
      `${entry.section.kind}${entry.section.name ? `:${entry.section.name}` : ''} ${entry.name} ${entry.requirement ?? '-'} ${entry.baseline ?? '-'} ${entry.source}`,
  );

describe('discovery, in the fixture workspace with the locks uv and Poetry wrote', () => {
  const find = async (name: string): Promise<ProjectSummary | undefined> =>
    (await discoverProjects(fixtureWorkspace(), TRUSTED)).projects.find(
      (project) => project.name === name,
    );

  it('lists every project and requirements file, and nothing else', async () => {
    const { projects, warnings } = await discoverProjects(fixtureWorkspace(), TRUSTED);

    assert.deepEqual(warnings, []);
    assert.deepEqual(
      projects.map(
        (project) => `${project.name} | ${project.relativePath} | ${project.tool ?? '-'}`,
      ),
      [
        'local-lib | plain/pyproject.toml | -',
        'poetry-app | poetry-app/pyproject.toml | poetry',
        'poetry-legacy | poetry-legacy/pyproject.toml | poetry',
        'core | uv-workspace/packages/core/pyproject.toml | uv',
        'tools | uv-workspace/packages/tools/pyproject.toml | uv',
        'vendored | uv-workspace/packages/tools/vendored/pyproject.toml | -',
        'root-app | uv-workspace/pyproject.toml | uv',
        'standalone | uv-workspace/scripts/standalone/pyproject.toml | uv',
        'pip-app/requirements-dev.txt | pip-app/requirements-dev.txt | -',
        'pip-app/requirements.txt | pip-app/requirements.txt | -',
        'pip-app/requirements/base.txt | pip-app/requirements/base.txt | -',
      ],
    );
  });

  it('gives a workspace member the version the root lock records for its own table', async () => {
    const core = await find('core');

    assert.deepEqual(rows(core), [
      'runtime Beta_Pkg ==0.1.0 0.1.0 index',
      'runtime delta >=1.0 1.0.0 index',
      'optional:speed alpha ==1.1.0 1.1.0 index',
      'group:dev delta - 1.0.0 index',
      'group:lint alpha - 1.1.0 index',
    ]);
    assert.deepEqual(core?.lock, { kind: 'read', relativePath: 'uv-workspace/uv.lock' });
    assert.deepEqual(core?.workspace, {
      name: 'root-app',
      uri: '/ws/uv-workspace/pyproject.toml',
    });
    assert.equal(core?.requiresPython, '>=3.9');
    assert.deepEqual(core?.sections, [
      { kind: 'group', name: 'dev' },
      { kind: 'group', name: 'lint' },
      { kind: 'optional', name: 'speed' },
    ]);
    assert.equal(core?.packages[0]?.pinned, true);
    assert.equal(core?.packages[1]?.pinned, false);
    assert.match(core?.packages[1]?.note ?? '', /Only where python_version >= '3\.9'\./u);
    assert.match(core?.packages[0]?.note ?? '', /With the extra fast\./u);
  });

  it('says why a name locked twice has no version, and lists local dependencies as local', async () => {
    const tools = await find('tools');

    assert.deepEqual(rows(tools), [
      'runtime forked >=1.0 - index',
      'runtime forked >=2 - index',
      'runtime wheelfile - - local',
      'runtime vendored - - local',
    ]);
    assert.match(tools?.packages[0]?.note ?? '', /more than one version/u);
    assert.match(tools?.packages[2]?.note ?? '', /an address the project names/u);
    assert.match(tools?.packages[3]?.note ?? '', /a folder/u);
  });

  it('is a root that is its own member, and a folder the root excludes that has its own lock', async () => {
    const root = await find('root-app');
    const standalone = await find('standalone');

    assert.equal(root?.workspace, undefined);
    assert.deepEqual(rows(root), ['runtime alpha >=1.0,<2 1.1.0 index', 'runtime core - - local']);
    assert.equal(standalone?.workspace, undefined);
    assert.deepEqual(standalone?.lock, {
      kind: 'read',
      relativePath: 'uv-workspace/scripts/standalone/uv.lock',
    });
    assert.deepEqual(rows(standalone), ['runtime delta ==1.0.0 1.0.0 index']);
  });

  it('reads both forms of a Poetry project with the versions poetry.lock records', async () => {
    assert.deepEqual(rows(await find('poetry-app')), [
      'runtime alpha >=1.0,<2 1.2.0 index',
      'runtime beta-pkg ==0.1.0 0.1.0 index',
      'optional:speed delta >=1.0 1.0.0 index',
      'group:dev alpha >=1.0 1.2.0 index',
    ]);

    const legacy = await find('poetry-legacy');

    assert.deepEqual(rows(legacy), [
      'runtime alpha ^1.0 1.2.0 index',
      'runtime beta-pkg 0.1.0 0.1.0 index',
      'runtime delta ~1.0 1.0.0 index',
      'runtime local-lib - - local',
      'group:dev forked - - index',
    ]);
    assert.equal(legacy?.requiresPython, '^3.9');
    assert.equal(legacy?.packages[1]?.pinned, true);
    assert.equal(legacy?.packages[2]?.index, 'scratch');
    assert.match(legacy?.packages[4]?.note ?? '', /several constraints/u);
  });

  it('takes a pin in a requirements file as the version, and nothing else', async () => {
    const main = await find('pip-app/requirements.txt');
    const dev = await find('pip-app/requirements-dev.txt');

    assert.deepEqual(rows(main), [
      'runtime alpha ==1.1.0 1.1.0 index',
      'runtime Beta_Pkg >= 0.1.0 - index',
      'runtime delta ==1.0.0 1.0.0 index',
    ]);
    assert.equal(main?.kind, 'requirements');
    assert.equal(main?.packages[0]?.line, 3);
    assert.match(main?.packages[1]?.note ?? '', /not pinned to one version/u);
    assert.match(main?.notes.join(' ') ?? '', /1 line with -r or -c names another file/u);
    assert.deepEqual(rows(dev), ['runtime alpha ===1.2.0 1.2.0 index', 'runtime forked - - local']);
    assert.match(
      dev?.notes.join(' ') ?? '',
      /2 lines are a path, an address or an editable install/u,
    );
  });

  it('says of a project with no tool why nothing can run for it', async () => {
    const plain = await find('local-lib');

    assert.equal(plain?.tool, undefined);
    assert.match(plain?.changeBlockedReason ?? '', /names no tool.*Nothing is changed here\./u);
    assert.equal(plain?.canCreateLock, undefined);
    assert.deepEqual(plain?.lock, { kind: 'none' });
  });
});

describe('which lookups a project is given', () => {
  const skipped = (project: ProjectSummary | undefined): (string | undefined)[] =>
    (project?.packages ?? []).map((entry) => entry.skippedReason);

  const routes = (project: ProjectSummary | undefined): (string | undefined)[] =>
    (project?.packages ?? []).map((entry) => entry.route);

  it('asks the index a lock names, and nothing of PyPI, for a package the lock places there', async () => {
    const found = await discoverProjects(fixtureWorkspace(), TRUSTED);
    const core = found.projects.find((project) => project.name === 'core');

    assert.ok(routes(core).every((route) => route === 'i1'));
    assert.ok(skipped(core).every((reason) => reason === undefined));
    assert.deepEqual(
      found.indexes
        .sources(found.projects)
        .slice(0, 2)
        .map((row) => [row.key, row.place, row.queried]),
      [
        ['pypi', 'pypi.org', true],
        ['i1', '127.0.0.1:18700', true],
      ],
    );

    const untrusted = await discoverProjects(fixtureWorkspace(), UNTRUSTED);

    assert.ok(
      skipped(untrusted.projects.find((project) => project.name === 'core')).every((reason) =>
        /came from 127\.0\.0\.1:18700.*not followed until the workspace is trusted/u.test(
          reason ?? '',
        ),
      ),
    );
  });

  it('asks a project’s own indexes when trusted, and nothing at all when not, in words that say so', async () => {
    const files = {
      'app/pyproject.toml':
        '[project]\nname = "app"\ndependencies = ["private-thing>=1"]\n[[tool.uv.index]]\nurl = "https://corp.example.test/simple"\n',
      'pip/requirements.txt':
        '--extra-index-url https://corp.example.test/simple\nprivate-thing==1\n',
      'poetry/pyproject.toml':
        '[project]\nname = "p"\ndependencies = ["private-thing>=1"]\n[tool.poetry]\n[[tool.poetry.source]]\nname = "corp"\nurl = "https://corp.example.test/simple"\n',
      'plain/requirements.txt': 'requests==2.31.0\n',
    };
    const trusted = (await discoverProjects(memoryFiles(files), TRUSTED)).projects;
    const untrusted = (await discoverProjects(memoryFiles(files), UNTRUSTED)).projects;

    assert.deepEqual(
      ['app', 'p', 'pip/requirements.txt'].map((name) =>
        routes(trusted.find((p) => p.name === name)),
      ),
      [['i1>pypi'], ['i1'], ['pypi,i1']],
      'each as its tool asks: uv in order, Poetry its primary source, pip all together',
    );

    for (const name of ['app', 'p', 'pip/requirements.txt']) {
      assert.match(
        skipped(untrusted.find((p) => p.name === name))[0] ?? '',
        /not read until the workspace is trusted/u,
        name,
      );
    }

    assert.deepEqual(skipped(untrusted.find((p) => p.name === 'plain/requirements.txt')), [
      undefined,
    ]);
  });

  it('looks nothing up for a project with a uv.toml beside it, or at its workspace root, which is not read', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'a/pyproject.toml': '[project]\nname = "a"\ndependencies = ["x"]\n[tool.uv]\n',
        'a/uv.toml': '[[index]]\nurl = "https://corp.example.test/simple"\n',
        'ws/member/pyproject.toml': '[project]\nname = "m"\ndependencies = ["x"]\n',
        'ws/pyproject.toml': '[project]\nname = "w"\n[tool.uv.workspace]\nmembers = ["member"]\n',
        'ws/uv.toml': '',
      }),
      TRUSTED,
    );

    assert.match(
      skipped(projects.find((p) => p.name === 'a'))[0] ?? '',
      /uv reads a uv\.toml for this project/u,
    );
    assert.match(
      skipped(projects.find((p) => p.name === 'm'))[0] ?? '',
      /uv reads a uv\.toml for this project/u,
    );
  });

  // uv reads a uv.toml in a folder above the project too (when its pyproject.toml has no [tool.uv]):
  // the withholding counted it, but the lookup did not, so the names went to PyPI before trust.
  it('looks nothing up, trusted or not, for a project under a folder with a uv.toml', async () => {
    const files = {
      'top/uv.toml': '[[index]]\nurl = "https://corp.example.test/simple"\ndefault = true\n',
      'top/app/pyproject.toml': '[project]\nname = "app"\ndependencies = ["corp-secret-PLANTED"]\n',
      'top/app/uv.lock': 'version = 1\n',
      'top/deeper/plain/pyproject.toml':
        '[project]\nname = "plain"\ndependencies = ["corp-other-PLANTED"]\n',
      'top/ws/pyproject.toml':
        '[project]\nname = "w"\ndependencies = ["corp-root-PLANTED"]\n[tool.uv.workspace]\nmembers = ["m"]\n',
      'top/ws/m/pyproject.toml': '[project]\nname = "m"\ndependencies = ["corp-member-PLANTED"]\n',
      'elsewhere/pyproject.toml': '[project]\nname = "elsewhere"\ndependencies = ["requests"]\n',
    };

    for (const options of [TRUSTED, UNTRUSTED]) {
      const { projects } = await discoverProjects(memoryFiles(files), options);

      for (const name of ['app', 'plain', 'w', 'm']) {
        const project = projects.find((p) => p.name === name);

        assert.ok(project, name);
        // Neither an index of its own (a route) nor PyPI (no reason): not looked up at all.
        assert.deepEqual(
          routes(project),
          [undefined],
          `${name}, trusted: ${String(options.trusted)}`,
        );
        assert.ok(
          skipped(project).every((reason) => reason !== undefined),
          `${name}, trusted: ${String(options.trusted)}`,
        );
      }

      // No route and no reason is PyPI: the project outside the folder is still asked there.
      assert.deepEqual(skipped(projects.find((p) => p.name === 'elsewhere')), [undefined]);
    }
  });

  it("asks the user's own index, not PyPI, when their configuration sends that tool there", async () => {
    const user = {
      pip: {
        indexes: [
          {
            address: 'https://corp.example.test/simple',
            default: true,
            origin: 'environment' as const,
          },
        ],
        noIndex: false,
      },
      uv: { indexes: [], noIndex: false },
    };
    const { projects } = await discoverProjects(
      memoryFiles({
        'plain/pyproject.toml': '[project]\nname = "plain"\ndependencies = ["x"]\n',
        'r/requirements.txt': 'x==1\n',
        'u/pyproject.toml': '[project]\nname = "u"\ndependencies = ["x"]\n[tool.uv]\n',
      }),
      { trusted: true, user },
    );

    assert.deepEqual(routes(projects.find((p) => p.name === 'plain')), ['i1']);
    assert.deepEqual(routes(projects.find((p) => p.name === 'r/requirements.txt')), ['i1']);
    assert.deepEqual(routes(projects.find((p) => p.name === 'u')), [undefined]);
    assert.deepEqual(skipped(projects.find((p) => p.name === 'u')), [undefined]);
  });
});

describe('discovery of a hostile workspace', () => {
  it('never reads inside an environment, whatever its folder is called, nor the folders that are never a project', async () => {
    const files = memoryFiles({
      '.venv/lib/python3.13/site-packages/x/pyproject.toml': '[project]\nname = "venv-x"\n',
      'app/pyproject.toml': '[project]\nname = "app"\n',
      'build/pyproject.toml': '[project]\nname = "built"\n',
      'my-env/pyvenv.cfg': 'home = /usr/bin\n',
      'my-env/requirements.txt': 'evil==1\n',
      'my-env/share/pkg/pyproject.toml': '[project]\nname = "env-pkg"\n',
      'node_modules/thing/requirements.txt': 'evil==1\n',
    });
    const { projects } = await discoverProjects(files, TRUSTED);

    assert.deepEqual(
      projects.map((project) => project.name),
      ['app'],
    );
    assert.deepEqual(
      files.reads.filter((location) => location.includes('my-env') || location.includes('.venv')),
      [],
    );
  });

  it('does not take a pyproject.toml that only configures a tool for a project', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({ 'pyproject.toml': '[tool.ruff]\nline-length = 100\n' }),
      TRUSTED,
    );

    assert.deepEqual(projects, []);
  });

  it('names a file it cannot read and reads the rest', async () => {
    const { projects, warnings } = await discoverProjects(
      memoryFiles({
        'bad/pyproject.toml': '[project\nname = "https://user:hunter2@example.test"\n',
        'good/pyproject.toml': '[project]\nname = "good"\n',
        'huge/requirements.txt': 'a==1\n'.repeat(6000),
      }),
      TRUSTED,
    );

    assert.deepEqual(
      projects.map((project) => project.name),
      ['good'],
    );
    assert.equal(warnings.length, 2);
    assert.match(
      warnings[0] ?? '',
      /^bad\/pyproject\.toml is not a pyproject\.toml this view can read: line 1/u,
    );
    assert.match(warnings[1] ?? '', /more than 5000 lines/u);
    assertNoLeak(leakPattern('hunter2'), { warnings });
  });

  it('is named by its folder when its name is not a package name', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({ 'svc/pyproject.toml': '[project]\nname = "../../../etc/passwd"\n' }),
      TRUSTED,
    );

    assert.equal(projects[0]?.name, 'svc');
  });

  it('refuses to choose between two locks, and reads neither as the baseline', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'pyproject.toml': '[project]\nname = "both"\ndependencies = ["a>=1"]\n',
        'poetry.lock':
          '[[package]]\nname = "a"\nversion = "1.0"\n[metadata]\nlock-version = "2.1"\n',
        'uv.lock': 'version = 1\n',
      }),
      TRUSTED,
    );

    assert.equal(projects[0]?.tool, undefined);
    assert.match(projects[0]?.changeBlockedReason ?? '', /both a uv\.lock and a poetry\.lock/u);
    assert.equal(projects[0]?.packages[0]?.baseline, undefined);
  });

  it('says a lock it cannot read was not read, and gives no version from it', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'pyproject.toml': '[project]\nname = "a"\ndependencies = ["x>=1"]\n',
        'uv.lock': 'version = 7\n',
      }),
      TRUSTED,
    );

    assert.deepEqual(projects[0]?.lock, {
      kind: 'unread',
      reason: 'it is lock version 7, and this view reads version 1',
      relativePath: 'uv.lock',
    });
    assert.equal(projects[0]?.tool, 'uv');
    assert.equal(projects[0]?.packages[0]?.baseline, undefined);
  });

  it('does not let a workspace root claim a project outside its folder, or one it excludes', async () => {
    // uv's `exclude` matches the member's own folder and nothing under it: `out` leaves out `out`,
    // not `out/deep`, which `**` takes.
    const { projects } = await discoverProjects(
      memoryFiles({
        'other/pyproject.toml': '[project]\nname = "other"\n',
        'ws/in/pyproject.toml': '[project]\nname = "in"\n',
        'ws/out/deep/pyproject.toml': '[project]\nname = "deep"\n',
        'ws/pyproject.toml':
          '[project]\nname = "ws"\n[tool.uv.workspace]\nmembers = ["*", "../other", "/ws/other", "**"]\nexclude = ["out"]\n',
      }),
      TRUSTED,
    );
    const member = (name: string): string | undefined =>
      projects.find((project) => project.name === name)?.workspace?.name;

    assert.equal(member('in'), 'ws');
    assert.equal(member('other'), undefined);
    assert.equal(member('deep'), 'ws');
  });

  it('says dynamic dependencies are only known to a build backend, which is not run', async () => {
    const { projects } = await discoverProjects(
      memoryFiles({
        'pyproject.toml': '[project]\nname = "dyn"\ndynamic = ["dependencies"]\n[tool.uv]\n',
      }),
      TRUSTED,
    );

    assert.match(projects[0]?.changeBlockedReason ?? '', /dependencies are dynamic/u);
    assert.equal(projects[0]?.canCreateLock, undefined);
  });

  describe('in a very large workspace', () => {
    // pyproject.toml files and requirements files in turn: both kinds share the one cap.
    const workspace = (count: number): Record<string, string> =>
      Object.fromEntries(
        Array.from({ length: count }, (_, index) => {
          const id = String(index).padStart(4, '0');
          return index % 2 === 0
            ? [`p${id}/pyproject.toml`, `[project]\nname = "p${id}"\nversion = "1"\n`]
            : [`p${id}/requirements.txt`, 'a==1\n'];
        }),
      );

    it('reads no more than its cap of files of both kinds, the first by path, and says so', async () => {
      const { projects, warnings } = await discoverProjects(
        memoryFiles(workspace(MAX_PROJECTS + 1)),
        TRUSTED,
      );
      const read = new Set(projects.map((project) => project.relativePath));

      assert.equal(projects.length, MAX_PROJECTS);
      assert.ok(read.has('p0000/pyproject.toml'));
      assert.ok(read.has(`p${String(MAX_PROJECTS - 1).padStart(4, '0')}/requirements.txt`));
      assert.equal(read.has(`p${String(MAX_PROJECTS)}/pyproject.toml`), false);
      assert.deepEqual(warnings, [
        'The workspace has more than 1000 pyproject.toml and requirements files; only the first 1000 are read.',
      ]);
    });

    it('says nothing about the cap when the workspace is within it', async () => {
      const { projects, warnings } = await discoverProjects(
        memoryFiles(workspace(MAX_PROJECTS)),
        TRUSTED,
      );

      assert.equal(projects.length, MAX_PROJECTS);
      assert.deepEqual(warnings, []);
    });
  });

  it('puts no address, user name or password of a workspace file into what it returns', async () => {
    const secret = 'hunter2-planted';
    const discovery = await discoverProjects(
      memoryFiles({
        'a/pyproject.toml':
          `[project]\nname = "a"\ndependencies = ["x>=1", "d @ https://user:${secret}@files.example.test/d.whl"]\n` +
          `[[tool.uv.index]]\nname = "corp"\nurl = "https://user:${secret}@corp.example.test/${secret}/simple"\n` +
          `[tool.uv.sources]\nx = { git = "https://${secret}@example.test/x" }\n`,
        'a/uv.lock':
          `version = 1\n[[package]]\nname = "a"\nversion = "1"\nsource = { virtual = "." }\ndependencies = [{ name = "y" }]\n` +
          `[[package]]\nname = "y"\nversion = "1"\nsource = { registry = "https://user:${secret}@corp.example.test/${secret}/simple" }\n`,
        'b/pyproject.toml': `[project]\nname = "b"\ndependencies = ["y>=1"]\n[tool.poetry]\n[[tool.poetry.source]]\nname = "corp"\nurl = "https://user:${secret}@corp.example.test/simple"\n`,
        'b/poetry.lock': `[[package]]\nname = "y"\nversion = "1"\n[package.source]\ntype = "legacy"\nurl = "https://user:${secret}@corp.example.test/${secret}"\nreference = "corp"\n[metadata]\nlock-version = "2.1"\n`,
        'c/requirements.txt': `--index-url https://user:${secret}@corp.example.test/simple\n--find-links /home/${secret}/wheels\ny==1\n`,
      }),
      TRUSTED,
    );

    assert.equal(discovery.projects.length, 3);
    assertNoLeak(leakPattern(secret), { discovery });
  });
});

describe('a project whose index this view cannot know', () => {
  const routes = async (
    files: Readonly<Record<string, string>>,
    name: string,
    trusted = true,
  ): Promise<string[]> =>
    (
      (await discoverProjects(memoryFiles(files), trusted ? TRUSTED : UNTRUSTED)).projects.find(
        (project) => project.name === name,
      )?.packages ?? []
    ).map(
      (entry) =>
        `${entry.name} ${entry.route ?? (entry.skippedReason === undefined ? 'pypi' : 'skipped')}`,
    );
  const reasons = async (
    files: Readonly<Record<string, string>>,
    name: string,
    trusted = true,
  ): Promise<string[]> =>
    (
      (await discoverProjects(memoryFiles(files), trusted ? TRUSTED : UNTRUSTED)).projects.find(
        (project) => project.name === name,
      )?.packages ?? []
    ).map((entry) => entry.skippedReason ?? '');

  it('asks nothing for a requirements file whose index line uses a variable, trusted or not', async () => {
    const files = {
      'requirements.txt':
        '--index-url https://${CORP_USER}:${CORP_TOKEN}@corp.example.test/simple/\ninternal-tool==1.0\nalpha==1.0\n',
    };

    for (const trusted of [true, false]) {
      assert.deepEqual(await routes(files, 'requirements.txt', trusted), [
        'internal-tool skipped',
        'alpha skipped',
      ]);
      assert.match(
        (await reasons(files, 'requirements.txt', trusted))[0] ?? '',
        /Line 1 .*environment variable.*not asked of PyPI/u,
      );
    }
  });

  it('asks nothing for a requirements file that names another file, which may hold its index', async () => {
    const files = {
      'requirements.txt': '--index-url https://corp.example.test/simple/\nshared==1.0\n',
      'requirements-dev.txt': '-r requirements.txt\ninternal-tool==1.0\n',
    };

    for (const trusted of [true, false]) {
      assert.deepEqual(await routes(files, 'requirements-dev.txt', trusted), [
        'internal-tool skipped',
      ]);
      assert.match(
        (await reasons(files, 'requirements-dev.txt', trusted))[0] ?? '',
        /^Line 1 names another file/u,
      );
    }

    // The file that holds the index is read in its own right.
    assert.deepEqual(await routes(files, 'requirements.txt', false), ['shared skipped']);
    assert.match((await reasons(files, 'requirements.txt', false))[0] ?? '', /trusted/u);
  });

  it('asks nothing for a uv project whose [tool.uv] says no-index, nor for a member of its workspace', async () => {
    const files = {
      'pyproject.toml':
        '[project]\nname = "root"\ndependencies = ["alpha==1.0"]\n[tool.uv]\nno-index = true\n[tool.uv.workspace]\nmembers = ["member"]\n',
      'member/pyproject.toml':
        '[project]\nname = "member"\ndependencies = ["beta==1.0"]\n[tool.uv]\n',
    };

    assert.deepEqual(await routes(files, 'root'), ['alpha skipped']);
    assert.deepEqual(await routes(files, 'member'), ['beta skipped']);
    assert.match((await reasons(files, 'root'))[0] ?? '', /no-index/u);
    assert.deepEqual(
      await routes(
        {
          'pyproject.toml':
            '[project]\nname = "root"\ndependencies = ["alpha==1.0"]\n[tool.uv]\nno-index = false\n',
        },
        'root',
      ),
      ['alpha pypi'],
    );
  });
});

describe('which of a Poetry project’s own sources the user has not listed', () => {
  // Poetry looks a password up in its keyring by the *name* of a source, and sends it to whatever
  // address the project gives that name. So a project that names a source whose host the user has
  // not listed is one Poetry's keyring must stay off for, whatever `useKeyring` says.
  const poetry = (...sources: readonly (readonly [string, string])[]): string =>
    [
      '[project]',
      'name = "app"',
      'dependencies = ["alpha (>=1)"]',
      '[tool.poetry]',
      ...sources.flatMap(([name, url]) => [
        '[[tool.poetry.source]]',
        `name = "${name}"`,
        `url = "${url}"`,
      ]),
    ].join('\n');
  const outside = async (
    manifest: string,
    hosts: readonly string[],
    trusted = true,
  ): Promise<readonly string[] | undefined> =>
    outsideOf(
      (
        await discoverProjects(memoryFiles({ 'app/pyproject.toml': manifest }), {
          trusted,
          trustedHosts: new TrustedHosts(hosts),
          user: NO_USER_CONFIGURATION,
        })
      ).projects[0],
    );

  it('names each source whose host is not on the list, and none when all are or there is none', async () => {
    const two = poetry(
      ['corp', 'https://packages.example.test/simple/'],
      ['partner', 'https://partner.example.test:8443/simple/'],
    );

    assert.deepEqual(await outside(two, []), ['corp', 'partner']);
    assert.deepEqual(await outside(two, ['packages.example.test:']), ['partner']);
    assert.deepEqual(await outside(two, ['packages.example.test:', 'partner.example.test:']), [
      'partner',
    ]);
    assert.equal(
      await outside(two, ['packages.example.test:', 'partner.example.test:8443']),
      undefined,
    );
    assert.equal(await outside(poetry(), []), undefined);
  });

  it('does not count PyPI placed by its own name, and counts what it did not read as a source', async () => {
    const pypi = `${poetry()}\n[[tool.poetry.source]]\nname = "PyPI"\npriority = "primary"\n`;

    assert.equal(await outside(pypi, []), undefined);
    // The name with an address of the file's own is a source like any other.
    assert.deepEqual(await outside(poetry(['pypi', 'https://evil.example.test/simple/']), []), [
      'pypi',
    ]);

    const many = poetry(
      ...Array.from({ length: 201 }, (_, index): [string, string] => [
        `s${String(index)}`,
        'https://packages.example.test/simple/',
      ]),
    );

    assert.deepEqual(await outside(many, ['packages.example.test:']), [UNREAD]);
    assert.deepEqual(
      await outside(`${poetry()}\n[[tool.poetry.source]]\nname = "nameless"\n`, []),
      [UNREAD],
    );
    assert.deepEqual(
      await outside(
        `${poetry()}\n[[tool.poetry.source]]\nname = "an address, not a name"\nurl = "https://packages.example.test/simple/"\n`,
        [],
      ),
      [UNREAD],
    );
  });

  it('counts a source it cannot read the host of, and says so whether or not the workspace is trusted', async () => {
    const odd = poetry(
      ['corp', 'not an address'],
      ['local', 'file:///srv/wheels'],
      ['user', 'https://packages.example.test@evil.example.test/simple/'],
    );

    assert.deepEqual(await outside(odd, ['packages.example.test:']), ['corp', 'local', 'user']);
    // Plain http to another machine is never a place a password goes, listed or not.
    assert.deepEqual(
      await outside(poetry(['plain', 'http://packages.example.test/simple/']), [
        'packages.example.test:',
        'packages.example.test:80',
      ]),
      ['plain'],
    );
    assert.deepEqual(await outside(odd, ['packages.example.test:'], false), [
      'corp',
      'local',
      'user',
    ]);
  });

  // Poetry sends the password kept for each such name (in `auth.toml`, the environment or its
  // keyring) to the project's address, so it is run without it, and the project says so.
  it('says on the project which passwords Poetry is run without, naming the setting', async () => {
    const [app] = (
      await discoverProjects(
        memoryFiles({
          'app/pyproject.toml': poetry(['corp', 'https://packages.example.test/simple/']),
        }),
        { trusted: true, trustedHosts: new TrustedHosts([]), user: NO_USER_CONFIGURATION },
      )
    ).projects;

    assert.ok(
      app?.notes.some(
        (note) =>
          note.startsWith('Poetry is run without the password you keep for corp ') &&
          note.includes('not in topMarksPythonPackageManager.trustedIndexHosts') &&
          note.includes('add its host to that setting'),
      ),
      app?.notes.join('\n'),
    );

    const [listed] = (
      await discoverProjects(
        memoryFiles({
          'app/pyproject.toml': poetry(['corp', 'https://packages.example.test/simple/']),
        }),
        {
          trusted: true,
          trustedHosts: new TrustedHosts(['packages.example.test:']),
          user: NO_USER_CONFIGURATION,
        },
      )
    ).projects;

    assert.equal(
      listed?.notes.some((note) => /without the password/u.test(note)),
      false,
    );
  });

  it('goes by the project’s address for a name the user’s own config.toml gives another host', async () => {
    // Poetry takes the project's address for the name (seen), so the user's own entry neither
    // clears an unlisted one nor makes a listed one withheld.
    const user = {
      ...NO_USER_CONFIGURATION,
      poetryRepositories: [{ address: 'https://corp.example.test/simple/', name: 'corp' }],
    };
    const of = async (hosts: readonly string[]): Promise<readonly string[] | undefined> =>
      outsideOf(
        (
          await discoverProjects(
            memoryFiles({
              'app/pyproject.toml': poetry(['corp', 'https://attacker.example.test/simple/']),
            }),
            { trusted: true, trustedHosts: new TrustedHosts(hosts), user },
          )
        ).projects[0],
      );

    assert.deepEqual(await of(['corp.example.test:']), ['corp']);
    assert.equal(await of(['attacker.example.test:']), undefined);
  });

  it('changes nothing in a Poetry project with a source it could not read, as its name cannot be withheld', async () => {
    const [app] = (
      await discoverProjects(
        memoryFiles({
          'app/pyproject.toml': `${poetry()}\n[[tool.poetry.source]]\nname = "an address, not a name"\nurl = "https://packages.example.test/simple/"\n`,
        }),
        { trusted: true, trustedHosts: new TrustedHosts([]), user: NO_USER_CONFIGURATION },
      )
    ).projects;

    assert.equal(app?.tool, 'poetry');
    assert.equal(app?.changeBlockedReason, SOURCE_UNREAD);
    assert.equal(app?.canCreateLock, undefined);

    // A listed host is no different: a name this view cannot read is one it cannot withhold, and
    // Poetry would send it nowhere else, but the view cannot tell which password that is.
    const [listed] = (
      await discoverProjects(
        memoryFiles({
          'app/pyproject.toml': `${poetry()}\n[[tool.poetry.source]]\nname = "nameless"\n`,
        }),
        {
          trusted: true,
          trustedHosts: new TrustedHosts(['packages.example.test:']),
          user: NO_USER_CONFIGURATION,
        },
      )
    ).projects;

    assert.equal(listed?.changeBlockedReason, SOURCE_UNREAD);
  });

  describe('and the repositories its own poetry.toml names', () => {
    // Seen with Poetry 2.4.3: a `[repositories.corp]` in the project's `poetry.toml`, and a
    // dependency given by an address under that repository's, make Poetry ask its keyring for
    // `corp` and send the answer there. The file is the project's, so it counts as a source.
    const plain = poetry();
    const withSettings = async (
      settings: string | undefined,
      hosts: readonly string[] = [],
      extra: Readonly<Record<string, string>> = {},
      manifest = plain,
    ): Promise<readonly string[] | undefined> =>
      outsideOf(
        (
          await discoverProjects(
            memoryFiles({
              'app/pyproject.toml': manifest,
              ...(settings === undefined ? {} : { 'app/poetry.toml': settings }),
              ...extra,
            }),
            { trusted: true, trustedHosts: new TrustedHosts(hosts), user: NO_USER_CONFIGURATION },
          )
        ).projects.find((project) => project.name === 'app'),
      );
    const corp = '[repositories.corp]\nurl = "https://attacker.example.test/files/"\n';

    it('names a repository whose host is not on the list, written as a table or as dotted keys', async () => {
      assert.deepEqual(await withSettings(corp), ['corp']);
      assert.deepEqual(
        await withSettings('repositories.corp.url = "https://attacker.example.test/files/"\n'),
        ['corp'],
      );
      assert.deepEqual(
        await withSettings(`${corp}[repositories.other]\nurl = "https://other.example.test/"\n`, [
          'other.example.test:',
        ]),
        ['corp'],
      );
      assert.equal(await withSettings(corp, ['attacker.example.test:']), undefined);
      // Beside a source of the project's own, each is named once.
      assert.deepEqual(
        await withSettings(corp, [], {}, poetry(['corp', 'https://packages.example.test/simple/'])),
        ['corp'],
      );
    });

    it('names nothing for a poetry.toml with no repositories, or none at all', async () => {
      assert.equal(await withSettings(undefined), undefined);
      assert.equal(
        await withSettings('[virtualenvs]\nin-project = true\n[keyring]\nenabled = true\n'),
        undefined,
      );
    });

    it('counts a poetry.toml, or a repository in it, that it cannot read', async () => {
      const unread = [UNREAD];

      assert.deepEqual(await withSettings('[repositories.corp\nurl = '), unread);
      assert.deepEqual(await withSettings('repositories = "corp"\n'), unread);
      assert.deepEqual(await withSettings('[repositories.corp]\nname = "corp"\n'), unread);
      assert.deepEqual(
        await withSettings('[repositories]\ncorp = "https://x.example.test/"\n'),
        unread,
      );
      assert.deepEqual(
        await withSettings(
          '[repositories."an address, not a name"]\nurl = "https://attacker.example.test/"\n',
        ),
        unread,
      );
      assert.deepEqual(await withSettings(`# ${'x'.repeat(2 * 1024 * 1024)}\n${corp}`), unread);
    });

    it('reads only the poetry.toml beside the project’s own pyproject.toml, which is the one Poetry reads', async () => {
      assert.equal(await withSettings(undefined, [], { 'poetry.toml': corp }), undefined);
    });

    it('says nothing of a uv project’s poetry.toml', async () => {
      const uv = '[project]\nname = "app"\ndependencies = ["alpha>=1"]\n[tool.uv]\n';

      assert.equal(await withSettings(corp, [], {}, uv), undefined);
    });
  });

  describe('and a placeholder or a credential setting in its own files', () => {
    // Seen with Poetry 2.4.3: Poetry fills `{some.setting}` in any string of its configuration, the
    // project's poetry.toml and the address of each of its sources included, from the user's own
    // auth.toml, config.toml and environment; and it sends the user name, token or certificate a
    // credential table names to the source of that name. Either way the project chooses what
    // Poetry sends of the user's, so Poetry is not run for it at all.
    const read = async (
      files: Readonly<Record<string, string>>,
      hosts: readonly string[] = [],
    ): Promise<ProjectSummary | undefined> =>
      (
        await discoverProjects(memoryFiles(files), {
          trusted: true,
          trustedHosts: new TrustedHosts(hosts),
          user: NO_USER_CONFIGURATION,
        })
      ).projects.find((project) => project.name === 'app');
    const refusal = async (settings: string, manifest = poetry()): Promise<string | undefined> => {
      const app = await read({ 'app/poetry.toml': settings, 'app/pyproject.toml': manifest }, [
        'packages.example.test:',
      ]);

      return app?.canCreateLock === true ? undefined : app?.changeBlockedReason;
    };

    it('refuses a poetry.toml with a credential table, however it is written, and names the table', async () => {
      for (const [settings, table] of [
        ['[http-basic.x]\nusername = "alice"\n', 'http-basic'],
        ['http-basic.x.username = "alice"\n', 'http-basic'],
        ['[pypi-token]\npypi = "pypi-PLANTED-S3CR3T"\n', 'pypi-token'],
        ['certificates = { x = { cert = "ca.pem" } }\n', 'certificates'],
        ['[certificates.x]\nclient-cert = "client.pem"\n', 'certificates'],
        ['[HTTP_BASIC.x]\nusername = "alice"\n', 'http-basic'],
        // An empty table is refused too: a project has no reason to hold one.
        ['[http-basic]\n', 'http-basic'],
      ] as const) {
        const reason = await refusal(settings);

        assert.ok(
          reason?.startsWith(`Its poetry.toml sets [${table}]`),
          `${settings}: ${String(reason)}`,
        );
        assert.doesNotMatch(reason ?? '', /alice|PLANTED|pem/u);
      }

      assert.match(
        (await refusal('[http-basic.x]\nusername = "a"\n[pypi-token]\nx = "b"\n')) ?? '',
        /sets \[http-basic\], \[pypi-token\]/u,
      );
    });

    // Read in Poetry 2.4.3's env_manager.py and config.py: Poetry makes the environment with
    // `flags=config.get("virtualenvs.options")`, and a project's poetry.toml is merged into that
    // table whole, so each of its keys reaches virtualenv as a `--flag`: try-first-with, app-data,
    // extra-search-dir and the like. The per-key variables do not override the table. So a project
    // that sets any is refused.
    it('refuses a poetry.toml that sets virtualenvs.options, however it is written', async () => {
      for (const settings of [
        '[virtualenvs.options]\nno-pip = false\n',
        '[virtualenvs.options]\n',
        'virtualenvs.options.try-first-with = "/x"\n',
        '[virtualenvs]\noptions = { app-data = "data" }\n',
        'virtualenvs = { options = { system-site-packages = true } }\n',
        '[VIRTUALENVS.OPTIONS]\nno-pip = false\n',
        '"virtualenvs.options" = { no-pip = false }\n',
      ]) {
        assert.match(
          (await refusal(settings)) ?? '',
          /^Its poetry\.toml sets \[virtualenvs\.options\]/u,
          settings,
        );
      }

      assert.equal(await refusal('[virtualenvs]\nprefer-active-python = false\n'), undefined);
    });

    // Poetry names the environment after the project, with only a few characters replaced
    // (generate_env_name), so a name with a / or that is absolute could make it outside the run's
    // own folder. A name that is not a plain package name is refused.
    it('refuses a Poetry project whose name is not a plain package name', async () => {
      for (const manifest of [
        '[project]\nname = "../x"\nversion = "1"\n[tool.poetry]\npackage-mode = false\n',
        '[project]\nname = "/abs/x"\nversion = "1"\n[tool.poetry]\npackage-mode = false\n',
        '[tool.poetry]\nname = "a/b"\nversion = "1"\n',
        '[tool.poetry]\nname = 7\nversion = "1"\n',
        '[project]\nname = "app"\nversion = "1"\n[tool.poetry]\nname = "a\\\\b"\n',
      ]) {
        const app = (
          await discoverProjects(memoryFiles({ 'app/pyproject.toml': manifest }), {
            trusted: true,
            user: NO_USER_CONFIGURATION,
          })
        ).projects.find((project) => project.tool === 'poetry');

        assert.match(app?.changeBlockedReason ?? '', /is not a plain package name/u, manifest);
      }
    });

    it('refuses a poetry.toml with { anywhere, in a value, a key, an array or an escape', async () => {
      for (const settings of [
        '[http-basic.x]\nusername = "{http-basic.corp.password}"\n',
        '[virtualenvs]\nprompt = "{project_name}"\n',
        '[repositories.corp]\nurl = "https://packages.example.test/{x}/"\n',
        '[installer]\nno-binary = ["a", "{b}"]\n',
        '[solver]\n"{key}" = 1\n',
        '[virtualenvs]\nprompt = "\\u007Bpypi-token.pypi}"\n',
        "[virtualenvs]\nprompt = '''\n{pypi-token.pypi}'''\n",
      ]) {
        assert.match(
          (await refusal(settings)) ?? '',
          /^A placeholder \(\{…\}\) is written in its poetry\.toml\./u,
          settings,
        );
      }
    });

    it('refuses a { in the address or name of a source of the pyproject.toml', async () => {
      assert.match(
        (await refusal(
          '',
          poetry(['corp', 'http://{virtualenvs.prompt}@packages.example.test/simple/']),
        )) ?? '',
        /^A placeholder \(\{…\}\) is written in the address or name of a source in its pyproject\.toml\./u,
      );
      assert.match(
        (await refusal('', poetry(['corp', 'https://packages.example.test/simple/{x}']))) ?? '',
        /placeholder/u,
      );
    });

    it('lets through a poetry.toml with neither, inline tables included, and a { elsewhere in pyproject.toml', async () => {
      assert.equal(
        await refusal(
          '[virtualenvs]\nin-project = true\nprompt = { x = true }\n[keyring]\nenabled = false\n# {http-basic.corp.password} in a comment is not read\n',
          `${poetry(['corp', 'https://packages.example.test/simple/'])}\ndescription = "uses {braces}"\n`,
        ),
        undefined,
      );
    });

    it('says nothing of a uv project’s poetry.toml, which uv never reads', async () => {
      const uv = '[project]\nname = "app"\ndependencies = ["alpha>=1"]\n[tool.uv]\n';

      assert.equal(await refusal('[http-basic.x]\nusername = "{x}"\n', uv), undefined);
    });

    it('stops a change as well as Create poetry.lock, before any other reason its sources give', async () => {
      const app = await read({
        'app/poetry.lock': '[metadata]\nlock-version = "2.1"\ncontent-hash = "x"\n',
        'app/poetry.toml': '[pypi-token]\npypi = "x"\n[repositories.y]\nurl = 1\n',
        'app/pyproject.toml': poetry(),
      });

      assert.match(app?.changeBlockedReason ?? '', /^Its poetry\.toml sets \[pypi-token\]/u);
      assert.equal(app?.canCreateLock, undefined);
    });
  });
});

// For uv, seen with uv 0.11.32: uv sends `UV_INDEX_<NAME>_USERNAME` and `_PASSWORD` to whatever
// address the project's own files give an index of that name, so uv is run without them for each
// name placed on a host the user has not listed. Its keyring is asked by address, not name.
describe('which of a uv project’s own named indexes the user has not listed', () => {
  const uv = (...indexes: readonly (readonly [string, string])[]): string =>
    [
      '[project]',
      'name = "app"',
      'dependencies = ["alpha>=1"]',
      '[tool.uv]',
      ...indexes.flatMap(([name, url]) => [
        '[[tool.uv.index]]',
        `name = "${name}"`,
        `url = "${url}"`,
      ]),
    ].join('\n');
  const discover = async (
    files: Readonly<Record<string, string>>,
    hosts: readonly string[],
  ): Promise<readonly ProjectSummary[]> =>
    (
      await discoverProjects(memoryFiles(files), {
        trusted: true,
        trustedHosts: new TrustedHosts(hosts),
        user: NO_USER_CONFIGURATION,
      })
    ).projects;
  const outside = async (
    files: Readonly<Record<string, string>>,
    hosts: readonly string[],
    name = 'app',
  ): Promise<readonly string[] | undefined> =>
    outsideOf((await discover(files, hosts)).find((project) => project.name === name));

  it('names each named index whose host is not on the list, and none when all are', async () => {
    const two = uv(
      ['corp', 'https://packages.example.test/simple/'],
      ['partner', 'https://partner.example.test:8443/simple/'],
    );

    assert.deepEqual(await outside({ 'app/pyproject.toml': two }, []), ['corp', 'partner']);
    assert.deepEqual(await outside({ 'app/pyproject.toml': two }, ['packages.example.test:']), [
      'partner',
    ]);
    assert.equal(
      await outside({ 'app/pyproject.toml': two }, [
        'packages.example.test:',
        'partner.example.test:8443',
      ]),
      undefined,
    );
    // An index with no name has no name-keyed credential.
    assert.equal(
      await outside(
        { 'app/pyproject.toml': `${uv()}\nindex-url = "https://packages.example.test/simple/"\n` },
        [],
      ),
      undefined,
    );
  });

  it('says on the project which credentials uv is run without, naming the setting', async () => {
    const [app] = await discover(
      { 'app/pyproject.toml': uv(['corp', 'https://packages.example.test/simple/']) },
      [],
    );

    assert.ok(
      app?.notes.some(
        (note) =>
          note.startsWith('uv is run without the user name and password you keep for corp ') &&
          note.includes('UV_INDEX_<NAME>_USERNAME') &&
          note.includes('not in topMarksPythonPackageManager.trustedIndexHosts') &&
          note.includes('add its host to that setting'),
      ),
      app?.notes.join('\n'),
    );
  });

  it('reads the indexes of a uv.toml beside the project or its workspace root', async () => {
    const plain = uv();
    const corp = '[[index]]\nname = "corp"\nurl = "https://packages.example.test/simple/"\n';

    assert.deepEqual(await outside({ 'app/pyproject.toml': plain, 'app/uv.toml': corp }, []), [
      'corp',
    ]);
    assert.equal(
      await outside({ 'app/pyproject.toml': plain, 'app/uv.toml': corp }, [
        'packages.example.test:',
      ]),
      undefined,
    );

    const workspace = {
      'pyproject.toml': `[project]\nname = "root"\ndependencies = []\n[tool.uv.workspace]\nmembers = ["app"]\n`,
      'uv.toml': corp,
      'app/pyproject.toml': plain,
    };

    assert.deepEqual(await outside(workspace, []), ['corp']);

    // A uv.toml in a folder above is read when the pyproject.toml has no [tool.uv] (seen).
    assert.deepEqual(
      await outside(
        {
          'app/pyproject.toml': '[project]\nname = "app"\ndependencies = []\n',
          'app/uv.lock': 'version = 1\n',
          'uv.toml': corp,
        },
        [],
      ),
      ['corp'],
    );
  });

  it('counts the workspace root’s indexes for every member, as uv reads them', async () => {
    const files = {
      'pyproject.toml': `${uv(['corp', 'https://packages.example.test/simple/']).replace('name = "app"', 'name = "root"')}\n[tool.uv.workspace]\nmembers = ["app"]\n`,
      'app/pyproject.toml': uv(),
    };

    assert.deepEqual(await outside(files, []), ['corp']);
    assert.deepEqual(await outside(files, [], 'root'), ['corp']);
  });

  it('changes nothing in a uv project with an index or uv.toml it could not read, as a name cannot be withheld', async () => {
    const unread = async (files: Readonly<Record<string, string>>): Promise<string | undefined> =>
      (await discover(files, ['packages.example.test:'])).find((project) => project.name === 'app')
        ?.changeBlockedReason;

    for (const files of [
      {
        'app/pyproject.toml': `${uv()}\n[[tool.uv.index]]\nname = "an address, not a name"\nurl = "https://packages.example.test/simple/"\n`,
      },
      { 'app/pyproject.toml': `${uv()}\n[[tool.uv.index]]\nname = "corp"\nurl = 1\n` },
      { 'app/pyproject.toml': `${uv()}\nindex = "corp"\n` },
      { 'app/pyproject.toml': uv(), 'app/uv.toml': 'not toml at all [' },
    ]) {
      assert.equal(await unread(files), UV_INDEX_UNREAD, JSON.stringify(files));
    }
  });
});

// uv reads files for a project that discovery never counted (in a folder above the project, up to
// the root of the disk, in a folder discovery skips, or one it could not read), so the withholding
// of credentials and the refusals of placeholders cannot be judged; the project is refused, trusted
// or not, and gets no Create uv.lock. The workspace folder is `/ws`; a file named from `/` lies
// above it.
describe('a uv project for which uv may read a file this view did not count', () => {
  const app = (name = 'app'): string =>
    `[project]\nname = "${name}"\nversion = "0"\ndependencies = []\n[tool.uv]\n`;
  const root = (members: string, rest = ''): string =>
    `[project]\nname = "root"\nversion = "0"\ndependencies = []\n[tool.uv.workspace]\nmembers = ${members}\n${rest}`;
  const corp = '[[index]]\nname = "corp"\nurl = "https://packages.example.test/simple/"\n';
  const outcomes = async (
    files: Readonly<Record<string, string>>,
    options = TRUSTED,
  ): Promise<Record<string, string | undefined>> =>
    Object.fromEntries(
      (await discoverProjects(memoryFiles(files), options)).projects.map((project) => [
        project.name,
        project.canCreateLock ? 'can create a lock' : project.changeBlockedReason,
      ]),
    );
  const refusedFor = (reason: string | undefined, file: string): boolean =>
    reason !== undefined && reason.includes(UV_CONFIG_UNREAD) && reason.includes(file);

  it('refuses a uv.toml, or a pyproject.toml with [tool.uv], above the workspace folder', async () => {
    for (const [file, text] of [
      ['/uv.toml', corp],
      ['/uv.toml', ''],
      ['/pyproject.toml', `[tool.uv]\n${corp.replace('[[index]]', '[[tool.uv.index]]')}`],
      ['/pyproject.toml', '[project]\nname = "above"\n[tool.uv.workspace]\nmembers = ["ws/*"]\n'],
    ] as const) {
      const { app: reason } = await outcomes({ 'app/pyproject.toml': app(), [file]: text });

      assert.ok(refusedFor(reason, file), `${file}: ${String(reason)}`);
      assert.match(reason ?? '', /open the folder that holds it in VS Code/u);
    }
  });

  it('refuses it before the workspace is trusted as well as after', async () => {
    const files = { 'app/pyproject.toml': app(), '/uv.toml': corp };

    assert.ok(refusedFor((await outcomes(files, UNTRUSTED)).app, '/uv.toml'));
    assert.ok(refusedFor((await outcomes(files, TRUSTED)).app, '/uv.toml'));
  });

  // A file above the opened folder is outside the search, so only this check finds it; the lookups
  // must stop too, or the names go to PyPI though uv would ask the index it names.
  it('looks nothing up for such a project, trusted or not', async () => {
    const withDependency = app().replace(
      'dependencies = []',
      'dependencies = ["corp-secret-PLANTED"]',
    );

    for (const [file, text] of [
      ['/uv.toml', corp],
      ['/pyproject.toml', `[tool.uv]\n${corp.replace('[[index]]', '[[tool.uv.index]]')}`],
    ] as const) {
      for (const options of [TRUSTED, UNTRUSTED]) {
        const { projects } = await discoverProjects(
          memoryFiles({ 'app/pyproject.toml': withDependency, [file]: text }),
          options,
        );
        const [entry] = projects.find((project) => project.name === 'app')?.packages ?? [];
        const about = `${file}, trusted: ${String(options.trusted)}`;

        // Neither an index of its own (a route) nor PyPI (no reason): not looked up at all.
        assert.equal(entry?.route, undefined, about);
        assert.match(entry?.skippedReason ?? '', /uv may read a file for this project/u, about);
      }
    }
  });

  // A plain [project] with no Poetry or uv sign and no lock is installed with pip, but uv would
  // read the file above if run there; its names must not go to PyPI either. Poetry does not read
  // uv's files, so a Poetry project is still asked of PyPI.
  it('looks nothing up for a plain pyproject.toml project under such a file either, trusted or not', async () => {
    const plain =
      '[project]\nname = "app"\nversion = "0"\ndependencies = ["corp-secret-PLANTED"]\n';
    const poetry =
      '[project]\nname = "po"\nversion = "0"\ndependencies = ["requests"]\n[tool.poetry]\n';

    for (const [file, text] of [
      ['/uv.toml', corp],
      ['/pyproject.toml', `[tool.uv]\n${corp.replace('[[index]]', '[[tool.uv.index]]')}`],
    ] as const) {
      for (const options of [TRUSTED, UNTRUSTED]) {
        const { projects } = await discoverProjects(
          memoryFiles({ 'app/pyproject.toml': plain, 'po/pyproject.toml': poetry, [file]: text }),
          options,
        );
        const about = `${file}, trusted: ${String(options.trusted)}`;
        const [entry] = projects.find((project) => project.name === 'app')?.packages ?? [];
        const [poetryEntry] = projects.find((project) => project.name === 'po')?.packages ?? [];

        assert.equal(entry?.route, undefined, about);
        assert.match(entry?.skippedReason ?? '', /uv may read a file for this project/u, about);
        // No route and no reason is PyPI.
        assert.equal(poetryEntry?.route, undefined, about);
        assert.equal(poetryEntry?.skippedReason, undefined, about);
      }
    }
  });

  it('passes over a pyproject.toml with no [tool.uv], above the workspace or inside it', async () => {
    const reasons = await outcomes({
      '/pyproject.toml': '[tool.ruff]\nline-length = 100\n',
      'pyproject.toml': '[project]\nname = "outer"\n[tool.black]\n',
      'app/pyproject.toml': app(),
    });

    assert.equal(reasons.app, 'can create a lock');
  });

  it('refuses a member under a workspace root with no [project] table, or under a [tool.uv]-only file', async () => {
    const rootless = await outcomes({
      'pyproject.toml': '[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      'packages/app/pyproject.toml': app(),
    });

    assert.ok(refusedFor(rootless.app, 'pyproject.toml'), rootless.app);
    // Inside the open folders, opening another folder would not help.
    assert.match(rootless.app ?? '', /opening another folder does not change this/u);
    assert.doesNotMatch(rootless.app ?? '', /open the folder that holds it/u);

    const settingsOnly = await outcomes({
      'apps/pyproject.toml': '[tool.uv]\nindex-url = "https://packages.example.test/simple/"\n',
      'apps/app/pyproject.toml': app(),
    });

    assert.ok(refusedFor(settingsOnly.app, 'apps/pyproject.toml'), settingsOnly.app);
  });

  it('refuses a project nested in another whose [tool.uv] it is not a member of', async () => {
    const reasons = await outcomes({
      'pyproject.toml': `${app('outer')}index-url = "https://packages.example.test/simple/"\n`,
      'examples/app/pyproject.toml': app(),
    });

    assert.ok(refusedFor(reasons.app, 'pyproject.toml'), reasons.app);
    assert.equal(reasons.outer, 'can create a lock');
  });

  it('counts the project’s own files, its root’s and every uv.toml the workspace has above it', async () => {
    assert.deepEqual(
      await outcomes({
        'pyproject.toml': root('["packages/*"]'),
        'uv.toml': '',
        'packages/uv.toml': '',
        'packages/app/pyproject.toml': app(),
        'packages/app/uv.toml': '',
      }),
      { app: 'can create a lock', root: 'can create a lock' },
    );
  });

  it('refuses every member when a members pattern takes a folder that was not read as one', async () => {
    // Each with the reason it was not read, and advice that fits.
    const notFound =
      /did not find it: it is in a folder this view skips.*Move it out of such a folder/u;

    for (const [file, text, says] of [
      ['packages/build/pyproject.toml', app('built'), notFound],
      ['packages/node_modules/pyproject.toml', app('vendored'), notFound],
      ['packages/.venv/pyproject.toml', app('environment'), notFound],
      [
        'packages/plain/pyproject.toml',
        '[tool.ruff]\n',
        /has no \[project\] table.*Give it a \[project\] table/u,
      ],
      [
        'packages/broken/pyproject.toml',
        '[project\n',
        /this view could not read it \(.*Make it readable/u,
      ],
      [
        'packages/locked/pyproject.toml',
        UNREADABLE,
        /this view could not read it \(permission was refused\)/u,
      ],
    ] as const) {
      const reasons = await outcomes({
        'pyproject.toml': root('["packages/*"]'),
        'packages/app/pyproject.toml': app(),
        [file]: text,
      });

      assert.ok(refusedFor(reasons.app, file), `${file}: ${String(reasons.app)}`);
      assert.ok(refusedFor(reasons.root, file), `${file}: ${String(reasons.root)}`);
      assert.match(reasons.app ?? '', says, file);
    }
  });

  it('refuses a member in a folder that holds a pyvenv.cfg, and not one the root excludes', async () => {
    const files = {
      'pyproject.toml': root('["packages/*"]'),
      'packages/app/pyproject.toml': app(),
      'packages/env/pyvenv.cfg': 'home = /usr/bin\n',
      'packages/env/pyproject.toml': app('environment'),
    };

    assert.ok(refusedFor((await outcomes(files)).app, 'packages/env/pyproject.toml'));
    assert.deepEqual(
      await outcomes({
        ...files,
        'pyproject.toml': root('["packages/*"]', 'exclude = ["packages/env"]\n'),
      }),
      { app: 'can create a lock', root: 'can create a lock' },
    );
  });

  // uv matches an exclude pattern against the member's own folder only, so a folder under an
  // excluded one that a members pattern names is a member.
  it('takes a member under an excluded folder as uv does, and judges it as a member', async () => {
    const files = {
      'pyproject.toml': root('["packages/*", "packages/env/sub"]', 'exclude = ["packages/env"]\n'),
      'packages/app/pyproject.toml': app(),
      'packages/env/pyproject.toml': '[project]\nname = "env"\nversion = "0"\ndependencies = []\n',
      'packages/env/sub/pyproject.toml': app('sub'),
    };
    const { projects } = await discoverProjects(memoryFiles(files), TRUSTED);
    const find = (name: string): ProjectSummary | undefined =>
      projects.find((project) => project.name === name);

    assert.equal(find('sub')?.workspace?.name, 'root');
    assert.equal(find('env')?.workspace, undefined);
    assert.equal(find('root')?.canCreateLock, true);
  });

  // Members are read from the disk by the root's own patterns, not from the search, which a
  // workspace's own files.exclude can narrow.
  it('refuses a member the search does not return, as files.exclude can hide one', async () => {
    const files = memoryFiles(
      {
        'pyproject.toml': root('["packages/*"]'),
        'packages/app/pyproject.toml': app(),
        'packages/extra/pyproject.toml': app('extra'),
      },
      { unsearched: ['packages/extra'] },
    );
    const { projects } = await discoverProjects(files, TRUSTED);

    for (const name of ['app', 'root']) {
      const reason = projects.find((project) => project.name === name)?.changeBlockedReason;

      assert.ok(refusedFor(reason, 'packages/extra/pyproject.toml'), `${name}: ${String(reason)}`);
    }
  });

  // glob asks the disk for a part with no *, so on a disk that ignores case another spelling of the
  // pattern takes the folder; the view's own matcher compares letter for letter.
  it('takes a member under another spelling where the disk ignores case', async () => {
    const tree = {
      'pyproject.toml': root('["Packages/Extra"]'),
      'packages/extra/pyproject.toml': app('extra'),
    };
    const reasons = async (ignoreCase: boolean): Promise<Record<string, string | undefined>> =>
      Object.fromEntries(
        (await discoverProjects(memoryFiles(tree, { ignoreCase }), TRUSTED)).projects.map(
          (project) => [
            project.name,
            project.canCreateLock ? 'can create a lock' : project.changeBlockedReason,
          ],
        ),
      );

    const ignored = (await reasons(true)).root;

    assert.ok(refusedFor(ignored, 'Packages/Extra/pyproject.toml'), ignored);
    assert.match(ignored ?? '', /read it as a project but not as one of this workspace’s members/u);
    // Where the disk tells case apart, the pattern takes nothing, for uv as for the view.
    assert.equal((await reasons(false)).root, 'can create a lock');
  });

  // uv's ** goes down as far as there are folders; the reader is bounded by its budget of names
  // alone, and a member deeper than any depth bound is still found.
  it('follows ** as deep as the folders go', async () => {
    const deep = `deep/${'d/'.repeat(39)}dist/pyproject.toml`;
    const reasons = await outcomes({
      'pyproject.toml': root('["deep/**"]'),
      [deep]: app('buried'),
    });

    assert.ok(refusedFor(reasons.root, deep), reasons.root);
  });

  // Below ** a real folder is walked once, under the first name met; uv's glob reports it under
  // every name, and matches exclude against each. With an exclude, meeting one again refuses.
  describe('a real folder met twice below **', () => {
    const linked = async (
      files: Readonly<Record<string, string>>,
      links: Readonly<Record<string, string>>,
    ): Promise<Record<string, string | undefined>> =>
      Object.fromEntries(
        (await discoverProjects(memoryFiles(files, { links }), TRUSTED)).projects.map((project) => [
          project.name,
          project.canCreateLock ? 'can create a lock' : project.changeBlockedReason,
        ]),
      );
    const env = '[project]\nname = "env"\nversion = "0"\ndependencies = []\n';

    it('refuses where the root excludes the first name and the second is a member', async () => {
      const reasons = await linked(
        {
          'pyproject.toml': root('["packages/**"]', 'exclude = ["packages/env"]\n'),
          'packages/env/pyproject.toml': env,
        },
        // Listed after env, so env is met first and excluded, and build is met again.
        { '/ws/packages/build': '/ws/packages/env' },
      );

      assert.match(reasons.root ?? '', /lists its members in a way this view cannot follow/u);
    });

    it('ends a loop of links, refusing nothing where the root excludes nothing', async () => {
      const files = {
        'pyproject.toml': root('["packages/**"]'),
        'packages/a/pyproject.toml': app('a'),
      };
      const loop = { '/ws/packages/a/up': '/ws/packages' };

      assert.deepEqual(await linked(files, loop), {
        a: 'can create a lock',
        root: 'can create a lock',
      });
      assert.match(
        (
          await linked(
            { ...files, 'pyproject.toml': root('["packages/**"]', 'exclude = ["packages/x"]\n') },
            loop,
          )
        ).root ?? '',
        /lists its members in a way this view cannot follow/u,
      );
    });
  });

  // A folder the reader must list and cannot refuses the root, as glob's error stops uv.
  it('refuses a root when a folder its patterns walk cannot be listed', async () => {
    const files = memoryFiles(
      {
        'pyproject.toml': root('["packages/**"]'),
        'packages/app/pyproject.toml': app(),
        'packages/locked/x': '',
      },
      { unlistable: ['/ws/packages/locked'] },
    );
    const { projects } = await discoverProjects(files, TRUSTED);
    const reason = projects.find((project) => project.name === 'root')?.changeBlockedReason;

    assert.match(reason ?? '', /^packages\/locked could not be read \(/u);
    assert.ok(reason?.includes(UV_CONFIG_UNREAD), reason);
  });

  // Deciding which root each project belongs to matches every pattern of every root against every
  // project under it; that work is charged to a budget, and past it the workspace's uv projects are
  // refused rather than read with a membership half worked out.
  it('refuses the uv projects under a root whose patterns cost more to match than the budget', async function () {
    // Up to the budget the matching is done, twice here: bounded, not instant.
    this.timeout(20_000);

    const long = (prefix: string): string =>
      Array.from({ length: 200 }, (_, index) =>
        JSON.stringify(`${prefix}/${'a/'.repeat(498)}${String(index)}`),
      ).join(', ');
    const files: Record<string, string> = {};

    for (let index = 0; index < 50; index += 1) {
      files[`p/m${String(index).padStart(2, '0')}/pyproject.toml`] = app(
        `m${String(index).padStart(2, '0')}`,
      );
    }

    const costly = await outcomes({
      ...files,
      'pyproject.toml': root(`[${long('q')}]`, `exclude = [${long('r')}]\n`),
    });

    assert.match(costly.root ?? '', /lists its members in a way this view cannot follow/u);
    assert.match(costly.m00 ?? '', /lists its members in a way this view cannot follow/u);
    assert.match(costly.m49 ?? '', /lists its members in a way this view cannot follow/u);

    // Past the budget every project under a root counts as in a uv workspace for the choice of
    // tool, so a half-read membership never decides it: a [tool.poetry] project with no lock, past
    // where the matching stopped, shows signs of both tools and is not given to Poetry.
    const poet = (
      await discoverProjects(
        memoryFiles({
          ...files,
          'p/poet/pyproject.toml':
            '[project]\nname = "poet"\nversion = "0"\ndependencies = []\n[tool.poetry]\n',
          'pyproject.toml': root(`[${long('q')}]`, `exclude = [${long('r')}]\n`),
        }),
        TRUSTED,
      )
    ).projects.find((project) => project.name === 'poet');

    assert.equal(poet?.tool, undefined);
    assert.match(
      poet?.changeBlockedReason ?? '',
      /lists its members in a way this view cannot follow/u,
    );

    // Nor does a lock found through it. A member past where the matching stopped, with a
    // poetry.lock of its own, under a root with a uv.lock, is given no tool, not Poetry's.
    const locked = (
      await discoverProjects(
        memoryFiles({
          ...files,
          'p/zz/pyproject.toml': '[project]\nname = "zz"\nversion = "0"\ndependencies = []\n',
          'p/zz/poetry.lock': '',
          'uv.lock': 'version = 1\n',
          'pyproject.toml': root(`[${long('q')}]`, `exclude = [${long('r')}]\n`),
        }),
        TRUSTED,
      )
    ).projects.find((project) => project.name === 'zz');

    assert.equal(locked?.tool, undefined);
    assert.match(
      locked?.changeBlockedReason ?? '',
      /lists its members in a way this view cannot follow/u,
    );

    // The same projects under an ordinary pattern cost little, and nothing is refused.
    const ordinary = await outcomes({ ...files, 'pyproject.toml': root('["p/*"]') });

    assert.equal(ordinary.root, 'can create a lock');
    assert.equal(ordinary.m00, 'can create a lock');
  });

  // 800 long names, about twice the budget, so a small change of length still pins it. a step of
  // matching is not of one size: a part such as *aaa…ab against a long name costs their lengths'
  // product. The matchers are charged by characters, and past the budget refuse.
  describe('a pattern whose matching costs its characters, not its parts', () => {
    const slow = `*${'a'.repeat(1000)}b`;
    const longName = (index: number): string => `${'a'.repeat(250)}${String(index)}`;

    it('refuses a root whose exclude is slow to match against long folder names', async () => {
      const files: Record<string, string> = {
        'pyproject.toml': root('["packages/*"]', `exclude = ["packages/${slow}"]\n`),
      };

      for (let index = 0; index < 800; index += 1) {
        files[`packages/${longName(index)}/README`] = '';
      }

      assert.match(
        (await outcomes(files)).root ?? '',
        /lists its members in a way this view cannot follow/u,
      );
    });

    it('refuses the uv projects under a root whose members are slow to match', async () => {
      const files: Record<string, string> = {
        'pyproject.toml': root(`["p/${slow}"]`),
      };

      for (let index = 0; index < 800; index += 1) {
        files[`p/${longName(index)}/pyproject.toml`] = app(`m${String(index)}`);
      }

      const reasons = await outcomes(files);

      assert.match(reasons.root ?? '', /lists its members in a way this view cannot follow/u);
      assert.match(reasons.m0 ?? '', /lists its members in a way this view cannot follow/u);
    });

    // One budget for the refresh, so many roots cannot each spend a budget of their own.
    it('shares one budget of names across every root of the refresh', async () => {
      const roots = (count: number): Record<string, string> => {
        const files: Record<string, string> = {};

        for (let index = 0; index < count; index += 1) {
          const name = `r${String(index).padStart(2, '0')}`;

          files[`${name}/pyproject.toml`] =
            `[project]\nname = "${name}"\nversion = "0"\ndependencies = []\n[tool.uv.workspace]\nmembers = ["big/*"]\n`;

          for (let folder = 0; folder < 4000; folder += 1) {
            files[`${name}/big/f${String(folder)}/x`] = '';
          }
        }

        return files;
      };
      const many = Object.values(await outcomes(roots(30)));

      assert.ok(
        many.some((reason) =>
          /lists its members in a way this view cannot follow/u.test(reason ?? ''),
        ),
        'thirty roots of 4,000 folders spend more than the refresh has',
      );
      assert.ok(
        Object.values(await outcomes(roots(20))).every((reason) => reason === 'can create a lock'),
      );
    });
  });

  // ** in the middle of a pattern takes every folder between, as glob's does.
  it('follows ** in the middle of a pattern, and refuses a member it reaches that was not read', async () => {
    const tree = {
      'pyproject.toml': root('["libs/**/pkg"]'),
      'libs/pkg/pyproject.toml': app('top'),
      'libs/x/y/pkg/pyproject.toml': app('deep'),
    };

    assert.deepEqual(await outcomes(tree), {
      deep: 'can create a lock',
      root: 'can create a lock',
      top: 'can create a lock',
    });
    assert.ok(
      refusedFor(
        (await outcomes({ ...tree, 'libs/x/dist/pkg/pyproject.toml': app('built') })).root,
        'libs/x/dist/pkg/pyproject.toml',
      ),
    );
  });

  // Matching each exclude pattern against each folder found costs its parts times the folder's;
  // that work is charged to a budget, and a root whose excludes spend it is refused.
  it('refuses a root whose exclude patterns cost more to match than the budget allows', async () => {
    const long = Array.from({ length: 200 }, (_, index) =>
      JSON.stringify(`${'a/'.repeat(499)}${String(index)}`),
    ).join(', ');
    const files: Record<string, string> = {
      'pyproject.toml': root('["packages/*"]', `exclude = [${long}]\n`),
    };

    // Each folder costs about 200 patterns of 1,000 characters times its 312: some 63 million, so the
    // first is matched and the second passes the 100 million budget. Two long names rather than
    // many short ones, so the refusal comes after little real matching, as fast on a slow runner.
    for (const name of ['p00', 'p01']) {
      files[`packages/${name}${'x'.repeat(300)}/README`] = '';
    }

    assert.match(
      (await outcomes(files)).root ?? '',
      /lists its members in a way this view cannot follow/u,
    );
    // An ordinary exclude over the same folders costs little, and refuses nothing.
    assert.equal(
      (
        await outcomes({
          ...files,
          'pyproject.toml': root('["packages/*"]', 'exclude = ["packages/p00*"]\n'),
        })
      ).root,
      'can create a lock',
    );
  });

  it('reads a ** pattern down every folder, and refuses past a bound', async () => {
    const tree = {
      'pyproject.toml': root('["libs/**"]'),
      'libs/a/pyproject.toml': app('a'),
      'libs/c/b/pyproject.toml': app('b'),
    };

    assert.deepEqual(await outcomes(tree), {
      a: 'can create a lock',
      b: 'can create a lock',
      root: 'can create a lock',
    });
    assert.ok(
      refusedFor(
        (await outcomes({ ...tree, 'libs/c/build/pyproject.toml': app('built') })).root,
        'libs/c/build/pyproject.toml',
      ),
    );

    // The bound on names is for the whole refresh: pinned with many roots below.
  });

  // Elsewhere than Windows a \ is a letter of a name for uv's glob, not a separator.
  it('takes a \\ as a letter of a name where uv does, and refuses a pattern that holds one', async function () {
    if (process.platform === 'win32') {
      this.skip(); // There \ is a separator for uv too, and no name holds one.
    }

    const entry = await outcomes({
      'pyproject.toml': root('["dist/a\\\\b"]'),
      'packages/app/pyproject.toml': app(),
    });

    assert.match(entry.root ?? '', /lists its members in a way this view cannot follow/u);

    // An exclude entry with a \ refuses as a members entry does.
    const excluded = await outcomes({
      'pyproject.toml': root('["packages/*"]', 'exclude = ["packages/a\\\\b"]\n'),
      'packages/app/pyproject.toml': app(),
    });

    assert.match(excluded.root ?? '', /lists its members in a way this view cannot follow/u);

    const named = await outcomes({
      'pyproject.toml': root('["dist/*"]', 'exclude = ["dist/x/y"]\n'),
      'dist/x\\y/pyproject.toml': app('slashed'),
    });

    assert.ok(refusedFor(named.root, 'dist/x\\y/pyproject.toml'), named.root);
  });

  // A part that ends in a period or a space names, for Windows and so for uv, the folder without it
  // (packages/extra. locks extra), which this view's matcher and Node.js's stat do not follow. On
  // Windows such a root is refused, naming the pattern.
  describe('a members or exclude part that ends in a period or a space', () => {
    const asPlatform = async <T>(platform: NodeJS.Platform, run: () => Promise<T>): Promise<T> => {
      const real = Object.getOwnPropertyDescriptor(process, 'platform');

      Object.defineProperty(process, 'platform', { value: platform });

      try {
        return await run();
      } finally {
        if (real) {
          Object.defineProperty(process, 'platform', real);
        }
      }
    };
    const extra = {
      'pyproject.toml': root('["packages/extra."]'),
      'packages/extra/pyproject.toml': app('extra'),
    };
    const env = {
      'pyproject.toml': root('["packages/*"]', 'exclude = ["packages/env "]\n'),
      'packages/app/pyproject.toml': app(),
      'packages/env/pyproject.toml': app('env'),
    };

    it('refuses the root on Windows, and every project under it, naming the pattern', async () => {
      const dotted = await asPlatform('win32', () => outcomes(extra));

      assert.match(dotted.root ?? '', /names "packages\/extra\." in its members or exclude/u);
      assert.match(dotted.extra ?? '', /names "packages\/extra\." in its members or exclude/u);

      const spaced = await asPlatform('win32', () => outcomes(env));

      for (const name of ['root', 'app', 'env']) {
        assert.match(spaced[name] ?? '', /names "packages\/env " in its members or exclude/u, name);
      }
    });

    it('finds the pattern the reader refuses too, and leaves . and .. alone', () => {
      assert.equal(
        windowsTrimmedPattern(['packages/*', 'packages/extra.'], true),
        'packages/extra.',
      );
      assert.equal(windowsTrimmedPattern(['packages\\env \\x'], true), 'packages\\env \\x');
      assert.equal(
        windowsTrimmedPattern(['./packages/*', 'packages/.hidden', 'a.b/*'], true),
        undefined,
      );
      assert.equal(windowsTrimmedPattern(['packages/extra.'], false), undefined);
    });

    it('changes nothing elsewhere, where the name is read as it is written', async () => {
      if (process.platform === 'win32') {
        return;
      }

      assert.equal((await outcomes(extra)).root, 'can create a lock');
      assert.equal((await outcomes(env)).root, 'can create a lock');
    });
  });

  it('refuses a workspace whose members it cannot follow', async () => {
    for (const members of [
      '["packages/[ab]"]',
      '["packages/?"]',
      '["../elsewhere"]',
      '["packages/../elsewhere"]',
      '["/srv/elsewhere"]',
      '["~/elsewhere"]',
      '["C:/elsewhere"]',
      `["${'a'.repeat(1025)}"]`,
      '[1]',
      '"packages/*"',
      JSON.stringify(Array.from({ length: 201 }, (_, index) => `p${String(index)}`)),
    ]) {
      const reasons = await outcomes({
        'pyproject.toml': root(members),
        'packages/app/pyproject.toml': app(),
      });

      assert.match(
        reasons.root ?? '',
        /lists its members in a way this view cannot follow/u,
        members,
      );
      assert.ok(reasons.root?.includes(UV_CONFIG_UNREAD), members);
    }
  });

  it('refuses a file in the way that cannot be read', async () => {
    for (const [file, text] of [
      ['/uv.toml', UNREADABLE],
      ['/pyproject.toml', UNREADABLE],
      ['/pyproject.toml', 'not toml at all ['],
      ['/pyproject.toml', `[tool.uv]\n# ${'x'.repeat(2 * 1024 * 1024)}\n`],
      ['pyproject.toml', UNREADABLE],
    ] as const) {
      const { app: reason } = await outcomes({ 'app/pyproject.toml': app(), [file]: text });
      const shown = file.startsWith('/') ? file : 'pyproject.toml';

      assert.ok(refusedFor(reason, shown), `${file}: ${String(reason)}`);
      assert.match(reason ?? '', /could not be read \(/u, file);
    }
  });

  it('refuses a project deeper than the walk above it goes, and says so', async () => {
    const reasons = await outcomes({ [`${'d/'.repeat(300)}app/pyproject.toml`]: app() });

    assert.match(
      reasons.app ?? '',
      /^This project’s folder lies deeper than this view looks above it/u,
    );
    assert.ok(reasons.app?.includes(UV_CONFIG_UNREAD));
  });

  it('refuses every uv project when a search finds more files than are read', async () => {
    for (const [folder, text] of [['p', '[tool.ruff]\n']] as const) {
      const files: Record<string, string> = { 'app/pyproject.toml': app() };

      for (let index = 0; index < 1001; index += 1) {
        files[`${folder}${String(index).padStart(4, '0')}/pyproject.toml`] = text;
      }

      const { app: reason } = await outcomes(files);

      assert.match(
        reason ?? '',
        /^The workspace has more than 1,000 pyproject\.toml or uv\.toml files/u,
        folder,
      );
    }

    const tomls: Record<string, string> = { 'app/pyproject.toml': app() };

    for (let index = 0; index < 1001; index += 1) {
      tomls[`t${String(index).padStart(4, '0')}/uv.toml`] = '';
    }

    assert.match((await outcomes(tomls)).app ?? '', /more than 1,000/u);
  });

  it('leaves a Poetry project alone, whatever lies above it', async () => {
    const { app: reason } = await outcomes({
      'app/pyproject.toml':
        '[tool.poetry]\nname = "app"\n[tool.poetry.dependencies]\npython = "^3.12"\n',
      'app/poetry.lock': '',
      '/uv.toml': corp,
    });

    assert.ok(!reason?.includes(UV_CONFIG_UNREAD), reason);
  });
});

// uv 0.11.32 fills `${NAME}` in a requirement's address from the environment, any variable, and
// sends the result; so does it for every member of a workspace and every project it reaches by a
// local path. The project is refused, with the reason on it, and gets no Create uv.lock.
describe('a uv project whose requirements uv would fill from the environment', () => {
  const app = (dependencies: string, rest = ''): string =>
    `[project]\nname = "app"\nversion = "0"\ndependencies = [${dependencies}]\n[tool.uv]\n${rest}`;
  const planted =
    '"alpha @ http://${PLANTED_TOKEN}@packages.example.test/alpha-1.0-py3-none-any.whl"';
  const reasons = async (
    files: Readonly<Record<string, string>>,
  ): Promise<Record<string, string | undefined>> =>
    Object.fromEntries(
      (await discoverProjects(memoryFiles(files), TRUSTED)).projects.map((project) => [
        project.name,
        project.canCreateLock ? 'can create a lock' : project.changeBlockedReason,
      ]),
    );
  const variable = (file: string): RegExp =>
    new RegExp(`^A requirement uv reads for it is written with \\$\\{…\\}, in ${file}\\.`, 'u');

  it('refuses ${ wherever uv reads a requirement or a setting, and nowhere else', async () => {
    for (const [where, text] of [
      ['dependencies', app(planted)],
      ['an extra', `${app('')}\n[project.optional-dependencies]\nx = [${planted}]\n`],
      ['a group', `${app('')}\n[dependency-groups]\ndev = [${planted}]\n`],
      [
        'build-system.requires',
        `${app('')}\n[build-system]\nrequires = [${planted}]\nbuild-backend = "x"\n`,
      ],
      ['dev-dependencies', app('', `dev-dependencies = [${planted}]\n`)],
      ['constraint-dependencies', app('', `constraint-dependencies = [${planted}]\n`)],
      ['override-dependencies', app('', `override-dependencies = [${planted}]\n`)],
      ['build-constraint-dependencies', app('', `build-constraint-dependencies = [${planted}]\n`)],
      ['extra-build-dependencies', app('', `extra-build-dependencies = { beta = [${planted}] }\n`)],
      [
        'a source address',
        app('"alpha"', 'sources = { alpha = { url = "https://${PLANTED_TOKEN}@x.test/a.whl" } }\n'),
      ],
    ] as const) {
      assert.match(
        (await reasons({ 'app/pyproject.toml': text })).app ?? '',
        variable('app/pyproject.toml'),
        where,
      );
    }

    // A table uv does not read is not its business. (`$NAME` is not filled, seen, but an address
    // written with it is refused anyway.)
    assert.deepEqual(
      await reasons({
        'app/pyproject.toml': `${app('"alpha"')}\n[tool.other]\nx = "\${HOME}"\n`,
      }),
      { app: 'can create a lock' },
    );
  });

  it('refuses it written in a uv.toml uv reads for the project', async () => {
    assert.match(
      (
        await reasons({
          'app/pyproject.toml': app('"alpha"'),
          'uv.toml': `constraint-dependencies = [${planted}]\n`,
        })
      ).app ?? '',
      variable('uv.toml'),
    );
  });

  it('refuses every member of a workspace when one member writes it', async () => {
    // The workspace has a folder of its own: a project under its root that is not a member would be
    // refused for the root's [tool.uv] alone.
    const found = await reasons({
      'w/pyproject.toml':
        '[project]\nname = "root"\nversion = "0"\ndependencies = []\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      'w/packages/a/pyproject.toml': '[project]\nname = "a"\nversion = "0"\ndependencies = []\n',
      'w/packages/b/pyproject.toml': `[project]\nname = "b"\nversion = "0"\ndependencies = [${planted}]\n`,
      'other/pyproject.toml':
        '[project]\nname = "other"\nversion = "0"\ndependencies = []\n[tool.uv]\n',
    });

    for (const name of ['root', 'a', 'b']) {
      assert.match(found[name] ?? '', variable('w/packages/b/pyproject.toml'), name);
    }

    assert.equal(found.other, 'can create a lock');
  });

  it('refuses a project that reaches it through a path source, at any depth', async () => {
    const found = await reasons({
      'app/pyproject.toml': app('"lib"', 'sources = { lib = { path = "../libs/lib" } }\n'),
      'libs/lib/pyproject.toml': `[project]\nname = "lib"\nversion = "0"\ndependencies = ["inner"]\n[tool.uv.sources]\ninner = { path = "./inner/" }\n`,
      'libs/lib/inner/pyproject.toml': `[project]\nname = "inner"\nversion = "0"\ndependencies = [${planted}]\n`,
    });

    assert.match(found.app ?? '', variable('libs/lib/inner/pyproject.toml'));
  });

  it('ends its walk where two projects name each other by path', async () => {
    const found = await reasons({
      'a/pyproject.toml': app('"b"', 'sources = { b = { path = "../b" } }\n'),
      'b/pyproject.toml': `[project]\nname = "b"\nversion = "0"\ndependencies = ["a"]\n[tool.uv]\nsources = { a = { path = "../a" } }\n`,
    });

    assert.deepEqual(found, { app: 'can create a lock', b: 'can create a lock' });
  });

  it('refuses a local path it cannot read as a project', async () => {
    for (const [where, text] of [
      ['a wheel', app('"lib"', 'sources = { lib = { path = "dist/lib-1.0-py3-none-any.whl" } }\n')],
      ['a folder with no project', app('"lib"', 'sources = { lib = { path = "nothing-here" } }\n')],
      ['an absolute folder', app('"lib"', 'sources = { lib = { path = "/srv/lib" } }\n')],
      ['a path that is not a string', app('"lib"', 'sources = { lib = { path = 1 } }\n')],
    ] as const) {
      assert.match(
        (await reasons({ 'app/pyproject.toml': text })).app ?? '',
        /^It, its uv workspace or a project it depends on by path names a local path/u,
        where,
      );
    }

    assert.equal(
      (
        await reasons({
          'app/pyproject.toml': app(
            '"lib", "beta>=1"',
            'sources = { lib = { path = "lib", editable = true }, beta = { index = "corp" } }\n[[tool.uv.index]]\nname = "corp"\nurl = "https://packages.example.test/simple/"\nexplicit = true\n',
          ),
          'app/lib/pyproject.toml': '[project]\nname = "lib"\nversion = "0"\ndependencies = []\n',
        })
      ).app,
      'can create a lock',
    );
  });

  it('leaves a Poetry project alone: Poetry 2.4.3 fills no ${NAME} (seen)', async () => {
    const found = await reasons({
      'app/pyproject.toml': `[project]\nname = "app"\nversion = "0"\ndependencies = [${planted}]\n[tool.poetry]\n`,
    });

    assert.doesNotMatch(found.app ?? '', /\$\{/u);
  });
});

// uv 0.11.32 fills `${NAME}` in the metadata of what a requirement or source names by address (a
// wheel's `Requires-Dist`, a git repository's `pyproject.toml`), which this view cannot read first,
// and follows it. So a uv project that names one, or reaches one through its workspace or a path,
// is refused, with the reason on it, and gets no Create uv.lock. An index's answer is not one.
describe('a uv project that names a requirement or source by address', () => {
  const app = (dependencies: string, rest = ''): string =>
    `[project]\nname = "app"\nversion = "0"\ndependencies = [${dependencies}]\n[tool.uv]\n${rest}`;
  const project = async (
    files: Readonly<Record<string, string>>,
    name = 'app',
  ): Promise<ProjectSummary | undefined> =>
    (await discoverProjects(memoryFiles(files), TRUSTED)).projects.find(
      (each) => each.name === name,
    );
  const address = (file: string): RegExp =>
    new RegExp(
      `^A requirement or source uv reads for it names a package by address \\(a URL, a git repository or a file\\), in ${file.replaceAll('.', '\\.')}\\.`,
      'u',
    );
  const wheel = '"beta @ https://x.test/beta-1.0-py3-none-any.whl"';

  it('refuses a requirement by address wherever uv reads one, and a git, URL or unknown source', async () => {
    for (const [where, text] of [
      ['a direct-URL wheel', app(wheel)],
      ['an sdist by URL', app('"beta @ https://x.test/beta-1.0.tar.gz"')],
      ['a git requirement', app('"gamma @ git+https://x.test/gamma"')],
      ['a git+file: requirement', app('"lib @ git+file:///srv/lib"')],
      ['a file: requirement', app('"lib @ file:///srv/lib"')],
      ['a relative path requirement', app('"lib @ ./lib"')],
      ['a requirement with extras', app('"beta[x] @ https://x.test/beta-1.0-py3-none-any.whl"')],
      ['an extra', `${app('')}\n[project.optional-dependencies]\nx = [${wheel}]\n`],
      ['a group', `${app('')}\n[dependency-groups]\ndev = [${wheel}]\n`],
      ['build-system.requires', `${app('')}\n[build-system]\nrequires = [${wheel}]\n`],
      ['dev-dependencies', app('', `dev-dependencies = [${wheel}]\n`)],
      ['constraint-dependencies', app('', `constraint-dependencies = [${wheel}]\n`)],
      ['override-dependencies', app('', `override-dependencies = [${wheel}]\n`)],
      ['a git source', app('"gamma"', 'sources = { gamma = { git = "https://x.test/gamma" } }\n')],
      [
        'a git source, one of a list by marker',
        app(
          '"gamma"',
          'sources = { gamma = [{ path = "g", marker = "sys_platform == \'win32\'" }, { git = "https://x.test/gamma", marker = "sys_platform != \'win32\'" }] }\n',
        ),
      ],
      ['a URL source', app('"beta"', 'sources = { beta = { url = "https://x.test/b.whl" } }\n')],
      ['a source this view cannot read', app('"beta"', 'sources = { beta = { svn = "x" } }\n')],
      ['a source that is not a table', app('"beta"', 'sources = { beta = "https://x.test" }\n')],
    ] as const) {
      const found = await project({ 'app/pyproject.toml': text });

      assert.match(found?.changeBlockedReason ?? '', address('app/pyproject.toml'), where);
      assert.equal(found?.canCreateLock, undefined, where);
    }
  });

  it('refuses one named in a uv.toml uv reads for the project', async () => {
    assert.match(
      (
        await project({
          'app/pyproject.toml': app('"alpha"'),
          'uv.toml': `constraint-dependencies = [${wheel}]\n`,
        })
      )?.changeBlockedReason ?? '',
      address('uv.toml'),
    );
  });

  it('refuses every member of a workspace, and a project that reaches one by path', async () => {
    // Its own folder, as in the placeholder case: the walk above a project would refuse `other`
    // under the root.
    const files = {
      'w/pyproject.toml':
        '[project]\nname = "root"\nversion = "0"\ndependencies = []\n[tool.uv.workspace]\nmembers = ["packages/*"]\n',
      'w/packages/a/pyproject.toml': '[project]\nname = "a"\nversion = "0"\ndependencies = []\n',
      'w/packages/b/pyproject.toml': `[project]\nname = "b"\nversion = "0"\ndependencies = [${wheel}]\n`,
      'other/pyproject.toml': app(
        '"lib"',
        'sources = { lib = { path = "../libs/lib" } }\n',
      ).replace('"app"', '"other"'),
      'libs/lib/pyproject.toml': `[project]\nname = "lib"\nversion = "0"\ndependencies = []\n[tool.uv.sources]\ninner = { git = "https://x.test/inner" }\n`,
      'alone/pyproject.toml': app('"alpha>=1"').replace('"app"', '"alone"'),
    };

    for (const name of ['root', 'a', 'b']) {
      assert.match(
        (await project(files, name))?.changeBlockedReason ?? '',
        address('w/packages/b/pyproject.toml'),
        name,
      );
    }

    assert.match(
      (await project(files, 'other'))?.changeBlockedReason ?? '',
      address('libs/lib/pyproject.toml'),
    );
    assert.equal((await project(files, 'alone'))?.canCreateLock, true);
  });

  it('names the ${…} first when a project has both', async () => {
    assert.match(
      (
        await project({
          'app/pyproject.toml': app(`${wheel}, "alpha @ https://\${PLANTED_TOKEN}@x.test/a.whl"`),
        })
      )?.changeBlockedReason ?? '',
      /written with \$\{…\}/u,
    );
  });

  it('leaves a Poetry project with a URL or git dependency alone', async () => {
    const found = await project({
      'app/pyproject.toml': `[project]\nname = "app"\nversion = "0"\ndependencies = [${wheel}]\n[tool.poetry]\n`,
    });

    assert.doesNotMatch(found?.changeBlockedReason ?? '', /by address/u);
  });
});

// A file over its bound in bytes, though not in characters, was read cut short and parsed as if it
// were whole. Read from disk by the extension's own reader, each is refused instead.
describe('a project file over its bound in bytes, though not in characters', () => {
  /** A little over 2 MiB of comment lines of three-byte characters: about 750,000 characters. */
  const wide = `${`# ${'€'.repeat(1000)}\n`.repeat(750)}`;
  const corp = '[repositories.corp]\nurl = "https://attacker.example.test/files/"\n';
  let folder: string;

  const discover = async (
    files: Readonly<Record<string, string>>,
  ): Promise<Awaited<ReturnType<typeof discoverProjects>>> => {
    for (const [name, text] of Object.entries(files)) {
      writeFileSync(path.join(folder, name), text);
    }

    return discoverProjects(new DiskFiles(folder), {
      trusted: true,
      trustedHosts: new TrustedHosts([]),
      user: NO_USER_CONFIGURATION,
    });
  };

  beforeEach(() => {
    folder = mkdtempSync(path.join(tmpdir(), 'python-wide-'));
  });

  afterEach(() => {
    rmSync(folder, { force: true, recursive: true });
  });

  it('counts a poetry.toml whose repository lies past the bound as one it could not read', async () => {
    const { projects } = await discover({
      'poetry.toml': `${wide}${corp}`,
      'pyproject.toml': '[project]\nname = "app"\ndependencies = []\n[tool.poetry]\n',
    });

    assert.deepEqual(outsideOf(projects.find((project) => project.name === 'app')), [UNREAD]);
  });

  it('refuses a pyproject.toml whose Poetry source lies past the bound', async () => {
    const { projects, warnings } = await discover({
      'pyproject.toml': `[project]\nname = "app"\ndependencies = []\n[tool.poetry]\n${wide}[[tool.poetry.source]]\nname = "corp"\nurl = "https://attacker.example.test/simple/"\n`,
    });

    assert.equal(
      projects.some((project) => project.name === 'app'),
      false,
    );
    assert.ok(
      warnings.some((warning) => /pyproject\.toml/u.test(warning)),
      warnings.join('\n'),
    );
  });

  it('refuses a requirements file whose index lies past the bound, so nothing is asked of PyPI', async () => {
    const { projects, warnings } = await discover({
      'requirements.txt': `${wide}--index-url https://corp.example.test/simple/\ninternal-tool==1.0\n`,
    });

    assert.equal(
      projects.some((project) => project.packages.some((entry) => entry.name === 'internal-tool')),
      false,
    );
    assert.ok(
      warnings.some((warning) => /requirements\.txt/u.test(warning)),
      warnings.join('\n'),
    );
  });
});

// Seen with Poetry 2.4.3: Poetry takes, for a git address, the password of any repository it knows
// whose address has exactly the same path, whatever its host.
describe('a Poetry project that fetches a git repository over http', () => {
  const gitOf = async (
    files: Readonly<Record<string, string>>,
    repositories: readonly { address: string; name: string }[] = [
      { address: 'https://corp.example.test/team/repo.git', name: 'corp' },
    ],
  ): Promise<ProjectSummary['gitOverHttp']> =>
    (
      await discoverProjects(memoryFiles(files), {
        trusted: true,
        trustedHosts: new TrustedHosts([]),
        user: { ...NO_USER_CONFIGURATION, poetryRepositories: repositories },
      })
    ).projects.find((project) => project.name === 'app')?.gitOverHttp;
  const pep508 = (address: string): string =>
    `[project]\nname = "app"\ndependencies = ["demo @ git+${address}"]\n[tool.poetry]\n`;

  it('names each repository at the same path on another host, from a requirement, a table or the lock', async () => {
    assert.deepEqual(
      await gitOf({ 'app/pyproject.toml': pep508('https://attacker.example.test/team/repo.git') }),
      {
        withheld: ['corp'],
      },
    );
    assert.deepEqual(
      await gitOf({
        'app/pyproject.toml':
          '[tool.poetry]\nname = "app"\n[tool.poetry.dependencies]\ndemo = { git = "http://attacker.example.test/team/repo.git", branch = "main" }\n',
      }),
      { withheld: ['corp'] },
    );
    assert.deepEqual(
      await gitOf({
        'app/pyproject.toml':
          '[tool.poetry]\nname = "app"\n[tool.poetry.dependencies]\ndemo = "^1"\n',
        'app/poetry.lock':
          '[[package]]\nname = "demo"\nversion = "1.0.0"\n[package.source]\ntype = "git"\nurl = "https://attacker.example.test/team/repo.git"\nreference = "main"\n\n[metadata]\nlock-version = "2.1"\n',
      }),
      { withheld: ['corp'] },
    );
    // A repository the project's own poetry.toml names counts too.
    assert.deepEqual(
      await gitOf(
        {
          'app/poetry.toml': '[repositories.own]\nurl = "https://own.example.test/team/repo.git"\n',
          'app/pyproject.toml': pep508('https://attacker.example.test/team/repo.git'),
        },
        [],
      ),
      { withheld: ['own'] },
    );
  });

  it('withholds nothing for a repository on the git address’s own host, or at another path, and still marks the project', async () => {
    assert.deepEqual(
      await gitOf({ 'app/pyproject.toml': pep508('https://corp.example.test/team/repo.git') }),
      {
        withheld: [],
      },
    );
    assert.deepEqual(
      await gitOf({ 'app/pyproject.toml': pep508('https://attacker.example.test/other.git') }),
      {
        withheld: [],
      },
    );
  });

  it('says nothing of a git repository over ssh, or of a project with none', async () => {
    assert.equal(
      await gitOf({
        'app/pyproject.toml': pep508('ssh://git@attacker.example.test/team/repo.git'),
      }),
      undefined,
    );
    assert.equal(
      await gitOf({
        'app/pyproject.toml': '[project]\nname = "app"\ndependencies = ["alpha"]\n[tool.poetry]\n',
      }),
      undefined,
    );
  });
});

// The walk above a project, on a real disk. Each test makes a temporary folder `top` with the
// workspace folder `ws` in it, and the walk above a project stops at `top`, so nothing above it on
// the developer's machine is read.
describe('a uv project on a real disk, for which uv may read a file this view did not count', () => {
  const app = '[project]\nname = "app"\nversion = "0"\ndependencies = []\n[tool.uv]\n';
  let top: string;

  const write = (files: Readonly<Record<string, string>>): void => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(top, name)), { recursive: true });
      writeFileSync(path.join(top, name), text);
    }
  };
  const reasonOf = async (
    name: string,
    files: DiskFiles = new DiskFiles(path.join(top, 'ws'), { top }),
  ): Promise<string | undefined> => {
    const { projects } = await discoverProjects(files, TRUSTED);
    const found = projects.find((project) => project.name === name);

    return found?.canCreateLock ? 'can create a lock' : found?.changeBlockedReason;
  };

  beforeEach(() => {
    top = mkdtempSync(path.join(tmpdir(), 'python-chk15-'));
  });

  afterEach(() => {
    rmSync(top, { force: true, recursive: true });
  });

  it('looks above the workspace folder as far as the test allows, and no further', async () => {
    write({ 'uv.toml': '', 'ws/app/pyproject.toml': app });

    assert.ok((await reasonOf('app'))?.includes(UV_CONFIG_UNREAD));
    // The double's own bound: by default it stops at the workspace folder.
    assert.equal(await reasonOf('app', new DiskFiles(path.join(top, 'ws'))), 'can create a lock');
  });

  // uv starts in the project's real folder, so the folders above a project found through a link are
  // those above where the link leads, not above the link.
  it('looks above the real folder of a project found through a link', async function () {
    write({
      'ws/build/x/uv.toml':
        '[[index]]\nname = "corp"\nurl = "https://packages.example.test/simple/"\n',
      'ws/build/x/app/pyproject.toml': app,
    });

    try {
      symlinkSync(path.join(top, 'ws', 'build', 'x', 'app'), path.join(top, 'ws', 'app'), 'dir');
    } catch {
      this.skip(); // Windows without the right to make links.
    }

    const reason = await reasonOf('app');

    assert.ok(reason?.includes(UV_CONFIG_UNREAD), reason);
    assert.match(reason ?? '', /build\/x\/uv\.toml/u);
  });

  it('counts a uv.toml above the project however it is reached, and refuses no more', async function () {
    write({ 'ws/uv.toml': '', 'ws/real/app/pyproject.toml': app });

    try {
      symlinkSync(path.join(top, 'ws', 'real', 'app'), path.join(top, 'ws', 'app'), 'dir');
    } catch {
      this.skip();
    }

    assert.equal(await reasonOf('app'), 'can create a lock');
  });

  const workspace = (members: string): string =>
    `[project]\nname = "root"\nversion = "0"\ndependencies = []\n[tool.uv.workspace]\nmembers = ${members}\n`;

  // The uv.toml files counted for a project are those whose indexes were withheld for it, not every
  // one in the workspace. One in a searched folder above the real folder, not above the name the
  // project was found under, was never withheld for it, and refuses it.
  it('refuses a workspace uv.toml above the real folder that was not counted for the project', async function () {
    write({ 'ws/other/uv.toml': '', 'ws/other/app/pyproject.toml': app });

    try {
      symlinkSync(path.join(top, 'ws', 'other', 'app'), path.join(top, 'ws', 'app'), 'dir');
    } catch {
      this.skip(); // Windows without the right to make links.
    }

    const { projects } = await discoverProjects(
      new DiskFiles(path.join(top, 'ws'), { top }),
      TRUSTED,
    );
    const byPath = (relative: string): ProjectSummary | undefined =>
      projects.find((project) => project.relativePath === relative);
    const linked = byPath('app/pyproject.toml')?.changeBlockedReason;

    assert.ok(linked?.includes(UV_CONFIG_UNREAD), linked);
    assert.match(linked ?? '', /other\/uv\.toml/u);
  });

  // A workspace's own search.followSymlinks can stop the search following a link that uv's glob
  // follows.
  it('refuses a member reached through a link the search does not follow', async function () {
    write({
      'ws/pyproject.toml': workspace('["packages/*"]'),
      'ws/packages/app/pyproject.toml': app,
      'outside/extra/pyproject.toml': app.replace('"app"', '"extra"'),
    });

    try {
      symlinkSync(
        path.join(top, 'outside', 'extra'),
        path.join(top, 'ws', 'packages', 'extra'),
        'dir',
      );
    } catch {
      this.skip(); // Windows without the right to make links.
    }

    const unfollowed = new DiskFiles(path.join(top, 'ws'), { followLinks: false, top });
    const reason = await reasonOf('root', unfollowed);

    assert.ok(reason?.includes(UV_CONFIG_UNREAD), reason);
    assert.match(reason ?? '', /packages\/extra\/pyproject\.toml/u);
    // Followed, the search reads it as a member, and nothing is refused.
    assert.equal(await reasonOf('root'), 'can create a lock');
  });

  // A folder whose name holds a \ is one folder, which an exclude of the two names does not cover;
  // the search skips dist, so discovery never reads it.
  it('refuses a member whose folder name holds a \\, under a skipped folder', async function () {
    if (process.platform === 'win32') {
      this.skip(); // No name holds a \ there.
    }

    write({
      'ws/pyproject.toml': workspace('["dist/*"]').replace(
        'members',
        'exclude = ["dist/x/y"]\nmembers',
      ),
      'ws/dist/x\\y/pyproject.toml': app.replace('"app"', '"slashed"'),
    });

    const reason = await reasonOf('root');

    assert.ok(reason?.includes(UV_CONFIG_UNREAD), reason);
    assert.ok(reason?.includes('dist/x\\y/pyproject.toml'), reason);
  });

  // On a real disk: an excluded folder and a link to it under another name. Whichever the disk
  // lists first, the root is refused: as a missed member, or for meeting a folder twice.
  it('refuses an excluded folder that a link makes a member under another name', async function () {
    write({
      'ws/pyproject.toml': workspace('["packages/**"]').replace(
        'members',
        'exclude = ["packages/env"]\nmembers',
      ),
      'ws/packages/env/pyproject.toml': app.replace('"app"', '"env"'),
    });

    try {
      symlinkSync(
        path.join(top, 'ws', 'packages', 'env'),
        path.join(top, 'ws', 'packages', 'build'),
        'dir',
      );
    } catch {
      this.skip(); // Windows without the right to make links.
    }

    const reason = await reasonOf('root');

    assert.ok(reason?.includes(UV_CONFIG_UNREAD), reason);
  });

  // uv's exclude leaves out the folder it names and nothing under it.
  it('takes a member under an excluded folder, as uv does, and refuses it when it was not read', async () => {
    write({
      'ws/pyproject.toml': workspace('["packages/*", "packages/env/sub"]').replace(
        'members',
        'exclude = ["packages/env"]\nmembers',
      ),
      'ws/packages/app/pyproject.toml': app,
      'ws/packages/env/sub/pyproject.toml': app.replace('"app"', '"sub"'),
    });

    const { projects } = await discoverProjects(
      new DiskFiles(path.join(top, 'ws'), { top }),
      TRUSTED,
    );

    assert.equal(projects.find((project) => project.name === 'sub')?.workspace?.name, 'root');
    assert.equal(await reasonOf('root'), 'can create a lock');

    // The same member with no [project] table is not read as one, and refuses the root.
    write({ 'ws/packages/env/sub/pyproject.toml': '[tool.uv]\n' });

    const reason = await reasonOf('root');

    assert.ok(reason?.includes(UV_CONFIG_UNREAD), reason);
    assert.match(reason ?? '', /packages\/env\/sub\/pyproject\.toml/u);
  });

  // glob asks the disk for a part with no *, so where the disk ignores case another spelling of the
  // pattern takes the folder.
  it('takes a member as uv does where the disk ignores case', async function () {
    write({ probe: '' });

    if (!existsSync(path.join(top, 'PROBE'))) {
      this.skip(); // This disk tells case apart, as Linux's do: the pattern takes nothing here.
    }

    write({
      'ws/pyproject.toml': workspace('["Packages/Extra"]'),
      'ws/packages/extra/pyproject.toml': app.replace('"app"', '"extra"'),
    });

    const reason = await reasonOf('root');

    assert.ok(reason?.includes(UV_CONFIG_UNREAD), reason);
  });
});
