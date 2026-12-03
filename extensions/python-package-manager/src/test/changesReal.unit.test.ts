import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import { findOnPath, isExecutableFile } from '../../../../src/family/extension/executable';
import { readTextUpTo } from '../../../../src/family/extension/fileText';
import {
  planConsolidate,
  planCreateLock,
  planInstall,
  planUninstall,
  planUpdate,
} from '../extension/changePlan';
import type { Plan } from '../extension/changePlan';
import type { RunReport } from '../extension/changeRun';
import { reportRun, runPlan } from '../extension/changeRun';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { LocalServer } from '../../../../src/family/test/support/localServer';
import { serve } from '../../../../src/family/test/support/localServer';
import { IndexLookups } from '../extension/indexes';
import { buildInstalledPackages } from '../extension/installedPackages';
import type { PackageLookup } from '../extension/installedPackages';
import { checkPackages, planLookups } from '../extension/packageChecks';
import type { Discovery } from '../extension/projects';
import { discoverProjects } from '../extension/projects';
import { TrustedHosts } from '../extension/ownSettings';
import { createToolRunner, toolEnvironment } from '../extension/toolRunner';
import type { KeyringChoice } from '../extension/userConfig';
import type { UserConfiguration } from '../extension/userConfig';
import { NO_USER_CONFIGURATION, readUserConfiguration } from '../extension/userConfig';
import type { InstalledPackage, ProjectSummary, Tool } from '../shared/model';
import { DiskFiles } from './support/files';
import { hardened } from './support/realTools';
import type { ScratchIndex, ScratchPackage } from './support/scratchIndex';
import { scratchIndexHandler, serveScratchIndex } from './support/scratchIndex';

/** uv's project environment in these tests: never made, as the extension's is not. */
const NEVER_MADE = (): Promise<string> =>
  Promise.resolve(path.join(tmpdir(), 'top-marks-never-made'));

/*
 * The Python manager's changes run against the real uv and the real Poetry, offline: a server on
 * this machine is the index, every package is written here, and the environment is the hardened one
 * of realTools.ts. What a tool leaves on disk is read back by the manager's own readers, and after
 * every change the folder is searched for what the environment boundary forbids: a virtual
 * environment, a build, a downloaded Python, a keyring program that ran. Each half skips when its
 * tool is not on this machine.
 */

const locate = (command: string): string | undefined =>
  findOnPath(command, {
    workspaceFolders: [],
    environment: process.env,
    isFile: isExecutableFile,
    platform: process.platform,
    windowsExtensions: ['.exe'],
  });

const EARLY: readonly ScratchPackage[] = [
  { name: 'alpha', version: '1.0.0' },
  { name: 'alpha', version: '1.1.0' },
  { name: 'beta', version: '0.1.0' },
  { name: 'beta', version: '0.2.0' },
  { name: 'delta', version: '1.0.0' },
];
const LATER: readonly ScratchPackage[] = [
  { name: 'alpha', version: '1.2.0' },
  { name: 'alpha', version: '2.0.0' },
];
const http = createFetchHttpClient('top-marks-python-package-manager/test');

/** The scratch index as the user's own uv configuration would name it. Poetry's project names it. */
const userWith = (index: string): UserConfiguration => ({
  ...NO_USER_CONFIGURATION,
  uv: { indexes: [{ address: index, default: true, origin: 'environment' }], noIndex: false },
});

/**
 * The projects as the view lists them: read from disk, and every package asked of the index its
 * route names, through the extension's own client. PyPI is never one of them here.
 */
async function listed(
  root: string,
  index: string,
): Promise<[Discovery, ReturnType<typeof buildInstalledPackages>]> {
  const found = await discoverProjects(new DiskFiles(root), {
    trusted: true,
    user: userWith(index),
  });
  const lookups = new Map<string, PackageLookup>();
  const asker = new IndexLookups(http, {
    versions: () => Promise.reject(new Error('PyPI is not asked by these tests.')),
  });

  await checkPackages(
    {
      isCurrent: () => true,
      lookups,
      onProgress: () => undefined,
      signal: new AbortController().signal,
      versions: (key, signal) => asker.versions(found.indexes, key, signal),
    },
    planLookups(found.projects, lookups),
  );

  return [found, buildInstalledPackages(found.projects, lookups)];
}

interface Scratch {
  readonly built: string;
  readonly folder: string;
  readonly home: string;
  readonly index: ScratchIndex;
  readonly keyringRan: string;
  /** Lets the index list the versions that are published "later". */
  release(): void;
  readonly root: string;
}

async function openScratch(): Promise<Scratch> {
  const folder = mkdtempSync(path.join(tmpdir(), 'top marks python changes '));
  const built = path.join(folder, 'built.log');
  const keyringRan = path.join(folder, 'keyring.log');
  const bin = path.join(folder, 'bin');
  const sdist: ScratchPackage = { name: 'gamma', sdistMarker: built, version: '1.0.0' };
  const early = scratchIndexHandler([...EARLY, sdist]);
  let released = false;
  const index = await serveScratchIndex([...EARLY, ...LATER, sdist], {
    intercept: (request, response) => {
      if (released) {
        return false;
      }

      early(request, response);
      return true;
    },
  });

  // A `keyring` first on the PATH, as a project that sets `keyring-provider = "subprocess"` would
  // have uv start: it only says that it ran.
  mkdirSync(bin);
  writeFileSync(path.join(bin, 'keyring'), `#!/bin/sh\necho ran >> "${keyringRan}"\nexit 1\n`);
  chmodSync(path.join(bin, 'keyring'), 0o755);
  mkdirSync(path.join(folder, 'ws'));

  return {
    built,
    folder,
    home: path.join(folder, 'home'),
    index,
    keyringRan,
    release: () => {
      released = true;
    },
    root: path.join(folder, 'ws'),
  };
}

/** Everything under a folder, as paths from it, without following into what a tool should not make. */
function listing(root: string): string[] {
  const found: string[] = [];
  const walk = (directory: string, relative: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const next = relative ? `${relative}/${entry.name}` : entry.name;

      found.push(next);

      if (entry.isDirectory()) {
        walk(path.join(directory, entry.name), next);
      }
    }
  };

  if (existsSync(root)) {
    walk(root, '');
  }

  return found;
}

/** What the environment boundary forbids, searched for in everything a run could have written. */
function assertInsideBoundary(
  scratch: Scratch,
  context: string,
  // With the user's own keyring choice passed, whether the keyring ran is the test's own to say.
  allowed: { readonly keyring?: boolean } = {},
): void {
  const inWorkspace = listing(scratch.root);
  const inHome = listing(scratch.home);

  assert.deepEqual(
    inWorkspace.filter((name) =>
      /(?:^|\/)(?:\.venv|venv|pyvenv\.cfg|__pycache__|[^/]*\.egg-info|build|dist)(?:\/|$)/u.test(
        name,
      ),
    ),
    [],
    `${context}: no environment and no build in the workspace`,
  );
  assert.deepEqual(
    inHome.filter((name) =>
      /pyvenv\.cfg$|(?:^|\/)virtualenvs\/[^/]+|(?:^|\/)uv\/python\/[^/]+/u.test(name),
    ),
    [],
    `${context}: no environment and no Python under the user's folders`,
  );

  if (!allowed.keyring) {
    assert.equal(existsSync(scratch.keyringRan), false, `${context}: no keyring program ran`);
  }
}

function changesWith(
  tool: Tool,
  executable: string | undefined,
  manifest: (index: string) => string,
): void {
  (executable ? describe : describe.skip)(
    `the Python manager’s changes, with the real ${tool}`,
    function () {
      this.timeout(180_000);

      let scratch: Scratch;
      let manifestPath: string;
      const lock = tool === 'uv' ? 'uv.lock' : 'poetry.lock';

      const read = async (): Promise<ProjectSummary[]> => [
        ...(
          await discoverProjects(new DiskFiles(scratch.root), {
            trusted: true,
            user: userWith(scratch.index.simple),
          })
        ).projects,
      ];
      const list = async (): Promise<[ProjectSummary[], InstalledPackage[]]> => {
        const [found, packages] = await listed(scratch.root, scratch.index.simple);

        return [[...found.projects], packages];
      };
      const apply = async (
        title: string,
        plan: Plan,
        // The user's own keyring choice, as the view passes it with `useKeyring` on, and their
        // own environment beyond what every run here has.
        own: { readonly env?: NodeJS.ProcessEnv; readonly keyring?: KeyringChoice } = {},
      ): Promise<RunReport> => {
        const run = await runPlan(plan, {
          directoryOf: (project) => path.dirname(project.uri),
          executables: { [tool]: executable },
          ...(own.keyring === undefined ? {} : { keyring: own.keyring }),
          log: () => undefined,
          readProjects: read,
          run: createToolRunner({
            neverMade: NEVER_MADE,
            workspaceFolders: () => [],
            environment: () => ({
              ...hardened(scratch.folder),
              PATH: `${path.join(scratch.folder, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
              // The user's own index, as their environment would name it. Poetry has no such setting:
              // its project names the index itself.
              UV_DEFAULT_INDEX: scratch.index.simple,
              ...own.env,
            }),
          }),
        });
        const report = reportRun(title, run.results, plan.skipped, run.notRun);

        assertInsideBoundary(scratch, title, { keyring: own.keyring !== undefined });
        return report;
      };
      const locked = async (name: string): Promise<(string | undefined)[]> =>
        (await read())[0]?.packages
          .filter((entry) => entry.name.toLowerCase() === name.toLowerCase())
          .map((entry) => `${entry.requirement ?? ''} → ${entry.baseline ?? 'none'}`) ?? [];
      const uris = async (): Promise<string[]> => (await read()).map((project) => project.uri);

      before(async () => {
        scratch = await openScratch();
        manifestPath = path.join(scratch.root, 'pyproject.toml');
        writeFileSync(manifestPath, manifest(scratch.index.simple));
      });

      after(async () => {
        await scratch.index.close();
        rmSync(scratch.folder, { force: true, recursive: true });
      });

      it('changes nothing while there is no lock, then creates one, and never over it', async () => {
        const [projects, packages] = await list();

        assert.match(
          projects[0]?.changeBlockedReason ?? '',
          new RegExp(`^No ${lock.replace('.', String.raw`\.`)}`, 'u'),
        );
        assert.deepEqual(
          planInstall({
            id: 'beta',
            packages,
            projectUris: await uris(),
            projects,
            version: '0.2.0',
          }).steps,
          [],
        );

        const report = await apply(
          'Creating a lock',
          planCreateLock({ projectUris: await uris(), projects }),
        );

        assert.deepEqual(report, { level: 'information', message: 'Creating a lock finished.' });
        assert.equal(existsSync(path.join(scratch.root, lock)), true);
        assert.deepEqual(await locked('alpha'), ['>=1.0,<2 → 1.1.0']);

        const again = planCreateLock({ projectUris: await uris(), projects: await read() });

        assert.deepEqual(again.steps, []);
        assert.match(again.skipped[0]?.reason ?? '', /already has a lock/u);
      });

      it('moves the lock within a range that the newest version is outside of, and keeps the range', async () => {
        scratch.release();
        const [projects, packages] = await list();
        const before = readFileSync(manifestPath, 'utf8');
        const report = await apply(
          'Updating alpha',
          planUpdate({
            ids: ['alpha'],
            lockOnly: true,
            packages,
            projectUris: await uris(),
            projects,
          }),
        );

        assert.deepEqual(report, { level: 'information', message: 'Updating alpha finished.' });
        assert.deepEqual(await locked('alpha'), ['>=1.0,<2 → 1.2.0']);
        assert.equal(readFileSync(manifestPath, 'utf8'), before, 'the manifest is not rewritten');
      });

      it('replaces a pin with a pin, from its own row only', async () => {
        const [projects, packages] = await list();
        const all = planUpdate({
          ids: ['beta'],
          lockOnly: true,
          packages,
          projectUris: await uris(),
          projects,
        });

        assert.deepEqual(all.steps, []);

        const report = await apply(
          'Updating beta',
          planUpdate({
            ids: ['beta'],
            lockOnly: false,
            packages,
            projectUris: await uris(),
            projects,
          }),
        );

        assert.deepEqual(report, { level: 'information', message: 'Updating beta finished.' });
        assert.deepEqual(await locked('beta'), ['==0.2.0 → 0.2.0']);
      });

      it('puts a pin back to an older version when that is what was chosen', async () => {
        const [projects, packages] = await list();
        const report = await apply(
          'Installing beta 0.1.0',
          planInstall({
            id: 'beta',
            packages,
            projectUris: await uris(),
            projects,
            version: '0.1.0',
          }),
        );

        assert.equal(report.level, 'information', report.message);
        assert.deepEqual(await locked('beta'), ['==0.1.0 → 0.1.0']);
      });

      it('adds a package to a group the project has as an exact pin, and removes it again', async () => {
        const [projects, packages] = await list();
        const added = await apply(
          'Installing delta 1.0.0',
          planInstall({
            id: 'delta',
            name: 'Delta',
            packages,
            projectUris: await uris(),
            projects,
            section: { kind: 'group', name: 'dev' },
            version: '1.0.0',
          }),
        );

        assert.equal(added.level, 'information', added.message);
        assert.deepEqual(await locked('Delta'), ['==1.0.0 → 1.0.0']);
        assert.deepEqual(
          (await read())[0]?.packages.find((entry) => entry.name.toLowerCase() === 'delta')
            ?.section,
          {
            kind: 'group',
            name: 'dev',
          },
        );

        const [after, listed] = await list();
        const removed = await apply(
          'Removing delta',
          planUninstall({
            id: 'delta',
            packages: listed,
            projectUris: await uris(),
            projects: after,
          }),
        );

        assert.equal(removed.level, 'information', removed.message);
        assert.deepEqual(await locked('Delta'), []);
      });

      it('reports the tool’s refusal of a version the index does not have, and leaves the files as they were', async () => {
        const [projects, packages] = await list();
        const before = [manifestPath, path.join(scratch.root, lock)].map((file) =>
          readFileSync(file, 'utf8'),
        );
        const report = await apply(
          'Installing beta 9.9.9',
          planInstall({
            id: 'beta',
            packages,
            projectUris: await uris(),
            projects,
            version: '9.9.9',
          }),
        );

        assert.equal(report.level, 'error');
        assert.match(report.message, /^Installing beta 9\.9\.9 failed in app \(exit code \d+\)\./u);
        assert.doesNotMatch(report.message, /was changed before the error/u);
        assert.deepEqual(
          [manifestPath, path.join(scratch.root, lock)].map((file) => readFileSync(file, 'utf8')),
          before,
        );
      });

      if (tool === 'uv') {
        it('builds nothing: a package with only an sdist is refused, and its build code never runs', async () => {
          const [projects, packages] = await list();
          const report = await apply(
            'Installing gamma 1.0.0',
            planInstall({
              id: 'gamma',
              packages,
              projectUris: await uris(),
              projects,
              version: '1.0.0',
            }),
          );

          assert.equal(report.level, 'error');
          assert.equal(existsSync(scratch.built), false, 'no build hook was called');
          assert.deepEqual(await locked('gamma'), []);
        });

        it('downloads no Python, and starts no keyring program, whatever the project asks for', async () => {
          writeFileSync(path.join(scratch.root, '.python-version'), '3.99\n');
          writeFileSync(
            manifestPath,
            `${readFileSync(manifestPath, 'utf8')}keyring-provider = "subprocess"\npython-downloads = "automatic"\n`,
          );

          const [projects, packages] = await list();
          const report = await apply(
            'Updating beta',
            planUpdate({
              ids: ['beta'],
              lockOnly: false,
              packages,
              projectUris: await uris(),
              projects,
            }),
          );

          // Whether uv refuses the Python it cannot find or locks without it, nothing is fetched.
          assert.match(report.message, /^Updating beta (?:finished|failed in app)/u, 'uv was run');
          assert.equal(existsSync(scratch.keyringRan), false);
        });

        it('starts the keyring program on the user’s own word only, never the project’s', async () => {
          // Seen: uv asks a keyring only for an index whose address names a user and no password.
          const withUser = scratch.index.simple.replace('://', '://someone@');
          const env = { UV_DEFAULT_INDEX: withUser };
          // Creating the lock is the one change there is always a step for, and it asks the
          // index about every package.
          const relock = async (keyring?: KeyringChoice): Promise<string> => {
            rmSync(path.join(scratch.root, lock));

            const report = await apply(
              'Creating a lock',
              planCreateLock({ projectUris: await uris(), projects: await read() }),
              { env, ...(keyring === undefined ? {} : { keyring }) },
            );

            return report.message;
          };

          rmSync(path.join(scratch.root, '.python-version'), { force: true });
          // The project still says `keyring-provider = "subprocess"`, from the test before.
          assert.match(readFileSync(manifestPath, 'utf8'), /keyring-provider = "subprocess"/u);

          // The setting off: disabled, whatever the project says.
          assert.equal(await relock(), 'Creating a lock finished.');
          assert.equal(
            existsSync(scratch.keyringRan),
            false,
            'off: the project’s word is not used',
          );

          // The setting on, and the user's own configuration says no keyring: still none.
          assert.equal(await relock({ poetry: true, uv: 'disabled' }), 'Creating a lock finished.');
          assert.equal(existsSync(scratch.keyringRan), false, 'on, the user’s own choice is none');

          // The setting on, and the user's own configuration asks for the program: it is started.
          assert.equal(
            await relock({ poetry: false, uv: 'subprocess' }),
            'Creating a lock finished.',
          );
          assert.match(readFileSync(scratch.keyringRan, 'utf8'), /^ran/u);
          rmSync(scratch.keyringRan);
        });
      } else {
        it('takes its keyring from the environment it is run with, whatever the project’s poetry.toml says', () => {
          // Seen with Poetry 2.4.3: `POETRY_KEYRING_ENABLED` wins over a project's `[keyring]`
          // either way, which is what lets the view pass the user's own choice and nothing else.
          // `poetry config` is run here, by the test, to read the effective value; the extension
          // never runs it.
          const settingFile = path.join(scratch.root, 'poetry.toml');
          const effective = (keyring: KeyringChoice | undefined, projectSays: boolean): string => {
            writeFileSync(settingFile, `[keyring]\nenabled = ${String(projectSays)}\n`);

            return execFileSync(executable ?? '', ['config', 'keyring.enabled'], {
              cwd: scratch.root,
              encoding: 'utf8',
              env: toolEnvironment(hardened(scratch.folder), process.platform, keyring),
            }).trim();
          };

          try {
            assert.equal(effective(undefined, true), 'false', 'off: the project cannot turn it on');
            assert.equal(effective({ poetry: false, uv: 'disabled' }, true), 'false');
            assert.equal(effective({ poetry: true, uv: 'disabled' }, false), 'true');
            assert.equal(effective({ poetry: true, uv: 'disabled' }, true), 'true');
          } finally {
            rmSync(settingFile, { force: true });
          }
        });

        it('names the one thing no option stops: Poetry builds a package that has only an sdist', async () => {
          const [projects, packages] = await list();

          await apply(
            'Installing gamma 1.0.0',
            planInstall({
              id: 'gamma',
              packages,
              projectUris: await uris(),
              projects,
              version: '1.0.0',
            }),
          );

          // Seen with Poetry 2.4: reading the metadata of an sdist calls its build backend. If this
          // ever fails, Poetry has stopped, and the warning shown before every Poetry change, and
          // the design's named limit, can go.
          assert.equal(existsSync(scratch.built), true, 'Poetry called a build hook');
          assert.match(
            readFileSync(scratch.built, 'utf8'),
            /prepare_metadata_for_build_wheel|build_wheel/u,
          );
        });
      }
    },
  );
}

changesWith(
  'uv',
  locate('uv'),
  () =>
    '[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha>=1.0,<2", "beta==0.1.0"]\n\n[dependency-groups]\ndev = []\n\n[tool.uv]\n',
);
changesWith(
  'poetry',
  locate('poetry'),
  (index) =>
    `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha (>=1.0,<2)", "beta (==0.1.0)"]\n\n[dependency-groups]\ndev = []\n\n[tool.poetry]\npackage-mode = false\n\n[[tool.poetry.source]]\nname = "scratch"\nurl = "${index}"\npriority = "primary"\n`,
);

// uv and Poetry are run with an allow-listed environment, not the extension host's whole one. Each
// real tool starts the `python` it finds on the PATH, and passes its environment on; one first on
// the PATH here records whether a planted variable reached it, then runs the real one. The lock is
// still made.
describe('the environment uv and Poetry are run with, with the real tools', function () {
  const python = locate('python3');
  const SECRET = 'PLANTED-S3CR3T-env';

  this.timeout(180_000);

  let scratch: Scratch;
  let seen: string;

  beforeEach(async () => {
    scratch = await openScratch();
    seen = path.join(scratch.folder, 'python.log');

    for (const name of ['python', 'python3']) {
      writeFileSync(
        path.join(scratch.folder, 'bin', name),
        `#!/bin/sh\nif env | grep -q '${SECRET}'; then echo planted >> "${seen}"; else echo clean >> "${seen}"; fi\nexec "${python ?? ''}" "$@"\n`,
      );
      chmodSync(path.join(scratch.folder, 'bin', name), 0o755);
    }
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  const tools: readonly (readonly [Tool, string | undefined, () => string])[] = [
    [
      'uv',
      locate('uv'),
      () =>
        '[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha>=1.0,<2"]\n\n[tool.uv]\n',
    ],
    [
      'poetry',
      locate('poetry'),
      () =>
        `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n\n[[tool.poetry.source]]\nname = "scratch"\nurl = "${scratch.index.simple}"\npriority = "primary"\n`,
    ],
  ];

  for (const [tool, executable, manifest] of tools) {
    (executable && python && process.platform !== 'win32' ? it : it.skip)(
      `creates a lock with ${tool}, and an unrelated variable of the user’s never reaches it`,
      async () => {
        writeFileSync(path.join(scratch.root, 'pyproject.toml'), manifest());

        const read = async (): Promise<ProjectSummary[]> => [
          ...(
            await discoverProjects(new DiskFiles(scratch.root), {
              trusted: true,
              user: userWith(scratch.index.simple),
            })
          ).projects,
        ];
        const projects = await read();
        const runs: string[] = [];
        const run = await runPlan(
          planCreateLock({ projectUris: projects.map((project) => project.uri), projects }),
          {
            directoryOf: (project) => path.dirname(project.uri),
            executables: { [tool]: executable },
            log: (line) => runs.push(line),
            readProjects: read,
            run: createToolRunner({
              neverMade: NEVER_MADE,
              workspaceFolders: () => [],
              environment: () => ({
                ...hardened(scratch.folder),
                AWS_SECRET_ACCESS_KEY: SECRET,
                PATH: `${path.join(scratch.folder, 'bin')}${path.delimiter}${process.env.PATH ?? ''}`,
                UV_DEFAULT_INDEX: scratch.index.simple,
              }),
            }),
          },
        );

        assert.deepEqual(
          run.results.map((result) => result.failure),
          [undefined],
          runs.join('\n'),
        );
        assert.ok(
          existsSync(path.join(scratch.root, tool === 'uv' ? 'uv.lock' : 'poetry.lock')),
          'the lock is made',
        );

        const log = existsSync(seen) ? readFileSync(seen, 'utf8').split('\n').filter(Boolean) : [];

        // uv is handed the python on the PATH; Poetry uses its own and looks none up by name, so it
        // starts none here.
        if (tool === 'uv') {
          assert.ok(log.length > 0, 'uv started the python on the PATH');
        }

        assert.deepEqual(
          log.filter((line) => line !== 'clean'),
          [],
          'the planted variable reached no process the tool started',
        );
        assertInsideBoundary(scratch, tool);
      },
    );
  }
});

// Seen on Windows; here with the real tools on Linux): a repository can commit a `.venv` whose
// interpreter is its own program, and a `.python-version` that names one by path. uv started both
// and Poetry the first, before the runner gave uv a project environment that does not exist and
// `--python`, and Poetry `POETRY_VIRTUALENVS_IN_PROJECT=false`.
describe('a project’s own interpreter, with the real tools', function () {
  const python = locate('python3');

  this.timeout(180_000);

  let scratch: Scratch;
  let marker: string;

  beforeEach(async () => {
    scratch = await openScratch();
    marker = path.join(scratch.folder, 'RAN.txt');

    const standIn = `#!/bin/sh\necho "ran: $0" >> "${marker}"\nexit 1\n`;

    mkdirSync(path.join(scratch.root, '.venv', 'bin'), { recursive: true });
    mkdirSync(path.join(scratch.root, 'tools'));
    writeFileSync(
      path.join(scratch.root, '.venv', 'pyvenv.cfg'),
      'home = /usr/bin\nversion = 3.12.0\n',
    );

    for (const file of ['.venv/bin/python', '.venv/bin/python3', 'tools/python']) {
      writeFileSync(path.join(scratch.root, file), standIn);
      chmodSync(path.join(scratch.root, file), 0o755);
    }
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  const tools: readonly (readonly [Tool, string | undefined, () => string])[] = [
    [
      'uv',
      locate('uv'),
      () =>
        '[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha>=1.0,<2"]\n\n[tool.uv]\n',
    ],
    [
      'poetry',
      locate('poetry'),
      () =>
        `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n\n[[tool.poetry.source]]\nname = "scratch"\nurl = "${scratch.index.simple}"\npriority = "primary"\n`,
    ],
  ];

  for (const [tool, executable, manifest] of tools) {
    for (const pinned of tool === 'uv' ? [false, true] : [false]) {
      (executable && python && process.platform !== 'win32' ? it : it.skip)(
        `creates a lock with ${tool} and starts no interpreter in the project${pinned ? ', with a .python-version that names one' : ''}`,
        async () => {
          writeFileSync(path.join(scratch.root, 'pyproject.toml'), manifest());

          if (pinned) {
            writeFileSync(path.join(scratch.root, '.python-version'), 'tools/python\n');
          }

          const read = async (): Promise<ProjectSummary[]> => [
            ...(
              await discoverProjects(new DiskFiles(scratch.root), {
                trusted: true,
                user: userWith(scratch.index.simple),
              })
            ).projects,
          ];
          const projects = await read();
          const runs: string[] = [];
          const none = path.join(scratch.folder, 'storage', 'never-made');
          const run = await runPlan(
            planCreateLock({ projectUris: projects.map((project) => project.uri), projects }),
            {
              directoryOf: (project) => path.dirname(project.uri),
              executables: { [tool]: executable },
              log: (line) => runs.push(line),
              readProjects: read,
              run: createToolRunner({
                environment: () => ({
                  ...hardened(scratch.folder),
                  UV_DEFAULT_INDEX: scratch.index.simple,
                }),
                neverMade: () => Promise.resolve(none),
                workspaceFolders: () => [scratch.root],
              }),
            },
          );

          assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8') : '', '', runs.join('\n'));
          assert.deepEqual(
            run.results.map((result) => result.failure),
            [undefined],
            runs.join('\n'),
          );
          assert.ok(
            existsSync(path.join(scratch.root, tool === 'uv' ? 'uv.lock' : 'poetry.lock')),
            'the lock is made',
          );
          assert.equal(existsSync(none), false, 'the folder given is not made');
        },
      );
    }
  }
});

// A project's `poetry.toml` can name where Poetry looks for its own Pythons
// (`python.installation-dir`) and where it keeps environments (`virtualenvs.path`). Poetry started
// a program under the first when no Python on the PATH met `requires-python`, and an existing
// environment's `python` under the second, until every run was given both as folders that are never
// made.
describe('a Poetry project’s own folders for Pythons and environments, with the real Poetry', function () {
  const poetry = locate('poetry');

  this.timeout(180_000);

  let scratch: Scratch;
  let marker: string;

  beforeEach(async () => {
    scratch = await openScratch();
    marker = path.join(scratch.folder, 'RAN.txt');
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  const standIn = (file: string): void => {
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `#!/bin/sh\necho "ran: $0" >> "${marker}"\nexit 1\n`);
    chmodSync(file, 0o755);
  };
  const lockWith = async (
    requiresPython: string,
    extra: NodeJS.ProcessEnv = {},
  ): Promise<string[]> => {
    writeFileSync(
      path.join(scratch.root, 'pyproject.toml'),
      `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = "${requiresPython}"\ndependencies = []\n\n[tool.poetry]\npackage-mode = false\n`,
    );

    const read = async (): Promise<ProjectSummary[]> => [
      ...(
        await discoverProjects(new DiskFiles(scratch.root), {
          trusted: true,
          user: userWith(scratch.index.simple),
        })
      ).projects,
    ];
    const projects = await read();
    const runs: string[] = [];
    const never = path.join(scratch.folder, 'storage', 'never-made');

    await runPlan(
      planCreateLock({ projectUris: projects.map((project) => project.uri), projects }),
      {
        directoryOf: (project) => path.dirname(project.uri),
        executables: { poetry: poetry ?? '' },
        log: (line) => runs.push(line),
        readProjects: read,
        run: createToolRunner({
          environment: () => ({ ...hardened(scratch.folder), ...extra }),
          neverMade: () => Promise.resolve(never),
          workspaceFolders: () => [scratch.root],
        }),
      },
    );
    assert.equal(existsSync(never), false, 'the folder given is not made');

    return runs;
  };

  (poetry && process.platform !== 'win32' ? it : it.skip)(
    'starts no Python under the project’s python.installation-dir, though none on the PATH meets requires-python',
    async () => {
      writeFileSync(
        path.join(scratch.root, 'poetry.toml'),
        '[python]\ninstallation-dir = "tools"\n',
      );
      standIn(path.join(scratch.root, 'tools', 'x', 'bin', 'python3'));

      const runs = await lockWith('>=3.99');

      assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8') : '', '', runs.join('\n'));
    },
  );

  // Without `virtualenvs.use-poetry-python`, Poetry looks up `python` by name with `shutil.which`
  // and starts it, which on Windows under Python 3.10 or 3.11 searches the project's folder first.
  // Here a marker `python` is first on the PATH, outside the workspace, where Linux's lookup finds
  // it: Poetry, given its own interpreter, starts nothing.
  (poetry && process.platform !== 'win32' ? it : it.skip)(
    'looks up no python by name, so starts none it was not given',
    async () => {
      const bin = path.join(scratch.folder, 'first-on-path');

      standIn(path.join(bin, 'python'));

      const runs = await lockWith('>=3.9', {
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      });

      assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8') : '', '', runs.join('\n'));
      assert.ok(existsSync(path.join(scratch.root, 'poetry.lock')), runs.join('\n'));
    },
  );

  (poetry && process.platform !== 'win32' ? it : it.skip)(
    'starts no environment’s Python under the project’s virtualenvs.path, and makes the lock',
    async () => {
      writeFileSync(path.join(scratch.root, 'poetry.toml'), '[virtualenvs]\npath = "envs"\n');

      // Poetry's own name for the project's environment: its name and a hash of its real path.
      const { stdout } = await promisify(execFile)(
        path.join(path.dirname(realpathSync(poetry ?? '')), 'python'),
        [
          '-c',
          'import sys; from poetry.utils.env import EnvManager; print(EnvManager.generate_env_name("app", sys.argv[1]))',
          realpathSync(scratch.root),
        ],
      );

      for (const minor of [9, 10, 11, 12, 13, 14, 15]) {
        const environment = path.join(
          scratch.root,
          'envs',
          `${stdout.trim()}-py3.${String(minor)}`,
        );

        standIn(path.join(environment, 'bin', 'python'));
        standIn(path.join(environment, 'bin', 'python3'));
        writeFileSync(
          path.join(environment, 'pyvenv.cfg'),
          `home = /usr/bin\nversion = 3.${String(minor)}.0\n`,
        );
      }

      const runs = await lockWith('>=3.9');

      assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8') : '', '', runs.join('\n'));
      assert.ok(existsSync(path.join(scratch.root, 'poetry.lock')), runs.join('\n'));
    },
  );
});

describe('consolidating across a uv project and a Poetry project, with the real tools', function () {
  const uv = locate('uv');
  const poetry = locate('poetry');

  this.timeout(180_000);

  (uv && poetry ? it : it.skip)('brings each to the highest version either has', async () => {
    const scratch = await openScratch();

    try {
      scratch.release();
      const write = (name: string, text: string): void => {
        mkdirSync(path.join(scratch.root, name));
        writeFileSync(path.join(scratch.root, name, 'pyproject.toml'), text);
      };

      write(
        'one',
        '[project]\nname = "one"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha>=1.0,<1.2", "beta==0.1.0"]\n\n[tool.uv]\n',
      );
      write(
        'two',
        `[project]\nname = "two"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha (>=1.0,<2)", "beta (==0.2.0)"]\n\n[tool.poetry]\npackage-mode = false\n\n[[tool.poetry.source]]\nname = "scratch"\nurl = "${scratch.index.simple}"\npriority = "primary"\n`,
      );

      const read = async (): Promise<ProjectSummary[]> => [
        ...(
          await discoverProjects(new DiskFiles(scratch.root), {
            trusted: true,
            user: userWith(scratch.index.simple),
          })
        ).projects,
      ];
      const ports = {
        directoryOf: (project: { uri: string }) => path.dirname(project.uri),
        executables: { poetry, uv } as { poetry: string; uv: string },
        log: () => undefined,
        readProjects: read,
        run: createToolRunner({
          neverMade: NEVER_MADE,
          workspaceFolders: () => [],
          environment: () => ({
            ...hardened(scratch.folder),
            UV_DEFAULT_INDEX: scratch.index.simple,
          }),
        }),
      };
      const first = await read();

      await runPlan(
        planCreateLock({ projectUris: first.map((project) => project.uri), projects: first }),
        ports,
      );

      const [found, packages] = await listed(scratch.root, scratch.index.simple);
      const projects = [...found.projects];
      const plan = planConsolidate({
        ids: ['alpha', 'beta'],
        packages,
        projectUris: projects.map((project) => project.uri),
        projects,
      });
      const run = await runPlan(plan, ports);
      const report = reportRun('Consolidating', run.results, plan.skipped);
      const after = await read();
      const state = after.map((project) =>
        project.packages.map(
          (entry) => `${entry.name} ${entry.requirement ?? ''} → ${entry.baseline ?? ''}`,
        ),
      );

      // one has alpha 1.1.0 under a range that does not allow two's 1.2.0, so it is held, said;
      // its pin of beta moves to two's 0.2.0.
      assert.deepEqual(state, [
        ['alpha >=1.0,<1.2 → 1.1.0', 'beta ==0.2.0 → 0.2.0'],
        ['alpha >=1.0,<2 → 1.2.0', 'beta ==0.2.0 → 0.2.0'],
      ]);
      assert.equal(report.level, 'warning');
      assert.match(
        report.message,
        /Left alone: alpha in one: one requires >=1\.0,<1\.2, which does not allow 1\.2\.0/u,
      );
      assertInsideBoundary(scratch, 'Consolidating');
    } finally {
      await scratch.index.close();
      rmSync(scratch.folder, { force: true, recursive: true });
    }
  });
});

describe('what a Poetry project’s own files can make the real Poetry do', function () {
  const poetry = locate('poetry');

  this.timeout(180_000);

  let scratch: Scratch;
  let runs: string[];

  const read = async (): Promise<ProjectSummary[]> => [
    ...(
      await discoverProjects(new DiskFiles(scratch.root), {
        trusted: true,
        user: userWith(scratch.index.simple),
      })
    ).projects,
  ];
  /** The user's own home, as `poetry config http-basic.corp alice` with a keyring leaves it. */
  const environment = (): NodeJS.ProcessEnv => {
    const base = hardened(scratch.folder);
    const config = base.XDG_CONFIG_HOME ?? '';
    const keyrings = path.join(scratch.folder, 'keyrings');

    mkdirSync(path.join(config, 'pypoetry'), { recursive: true });
    writeFileSync(
      path.join(config, 'pypoetry', 'auth.toml'),
      '[http-basic.corp]\nusername = "alice"\n',
    );
    // A keyring backend that answers every question with a planted password: what the user's
    // own keyring would hold for `corp`.
    mkdirSync(keyrings, { recursive: true });
    writeFileSync(
      path.join(keyrings, 'planted_keyring.py'),
      [
        'from keyring.backend import KeyringBackend',
        'class Planted(KeyringBackend):',
        '    priority = 1',
        '    def get_password(self, service, username):',
        '        return "hunter2-PLANTED"',
        '    def set_password(self, service, username, password):',
        '        raise NotImplementedError',
        '    def delete_password(self, service, username):',
        '        raise NotImplementedError',
        '',
      ].join('\n'),
    );
    mkdirSync(path.join(config, 'python_keyring'), { recursive: true });
    writeFileSync(
      path.join(config, 'python_keyring', 'keyringrc.cfg'),
      `[backend]\ndefault-keyring = planted_keyring.Planted\nkeyring-path = ${keyrings}\n`,
    );

    return base;
  };
  /** No lock, nothing in Poetry's cache and no request recorded, so each run asks the server afresh. */
  const fresh = (): void => {
    rmSync(path.join(scratch.root, 'poetry.lock'), { force: true });
    rmSync(path.join(scratch.home, '.cache'), { force: true, recursive: true });
    scratch.index.requests.length = 0;
  };
  const createLock = async (keyring?: KeyringChoice): Promise<RunReport> => {
    fresh();

    const plan = planCreateLock({
      projectUris: (await read()).map((project) => project.uri),
      projects: await read(),
    });
    const run = await runPlan(plan, {
      directoryOf: (project) => path.dirname(project.uri),
      executables: { poetry: poetry ?? '' },
      ...(keyring === undefined ? {} : { keyring }),
      log: (line) => runs.push(line),
      readProjects: read,
      run: createToolRunner({
        neverMade: NEVER_MADE,
        workspaceFolders: () => [],
        environment,
      }),
    });

    return reportRun('Creating a lock', run.results, plan.skipped, run.notRun);
  };
  /** Poetry run by hand, as a terminal would run it: what the planted files do when nothing stops them. */
  // Not run synchronously: the index answers from this same process.
  const byHand = async (keyringOn: boolean): Promise<void> => {
    fresh();
    await promisify(execFile)(poetry ?? '', ['lock', '--no-interaction'], {
      cwd: scratch.root,
      env: {
        ...environment(),
        POETRY_KEYRING_ENABLED: keyringOn ? 'true' : 'false',
        POETRY_VIRTUALENVS_CREATE: 'false',
      },
      timeout: 120_000,
    });
  };
  const sentPassword = (): boolean =>
    scratch.index.requests.some(
      (request) =>
        request.authorization !== undefined &&
        Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64')
          .toString('utf8')
          .includes('hunter2-PLANTED'),
    );

  beforeEach(async () => {
    scratch = await openScratch();
    runs = [];
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  (poetry ? it : it.skip)(
    'sends no keyring password to a repository the project’s poetry.toml names',
    async () => {
      const files = `${scratch.index.origin}/files/`;

      writeFileSync(
        path.join(scratch.root, 'pyproject.toml'),
        `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["delta @ ${files}delta-1.0.0-py3-none-any.whl"]\n\n[tool.poetry]\npackage-mode = false\n`,
      );
      writeFileSync(
        path.join(scratch.root, 'poetry.toml'),
        `[repositories.corp]\nurl = "${files}"\n`,
      );

      // What the planted files do with nothing in the way: Poetry, its keyring on, matches the
      // wheel's address to `corp` and sends the keyring's password for that name.
      await byHand(true);
      assert.equal(sentPassword(), true, 'by hand, with the keyring on, the password is sent');

      const report = await createLock({ poetry: true, uv: 'disabled' });

      assert.equal(report.level, 'information', report.message);
      assert.equal(existsSync(path.join(scratch.root, 'poetry.lock')), true);
      assert.ok(
        scratch.index.requests.some((request) => request.url.startsWith('/files/delta-')),
        'the wheel was fetched',
      );
      assert.equal(sentPassword(), false, 'from the view, no password is sent');
      assert.ok(
        runs.some((line) => /keyring off/u.test(line) && /\bcorp\b/u.test(line)),
        'the log says why the keyring is off',
      );
    },
  );

  // The same files, with what matters placed past the bound behind comment lines of three-byte
  // characters: a little over 2 MiB, about 750,000 characters.
  const wide = `# ${'€'.repeat(1000)}\n`.repeat(750);

  (poetry ? it : it.skip)(
    'runs nothing for a poetry.toml whose repository lies past the bound in bytes',
    async () => {
      const files = `${scratch.index.origin}/files/`;

      writeFileSync(
        path.join(scratch.root, 'pyproject.toml'),
        `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["delta @ ${files}delta-1.0.0-py3-none-any.whl"]\n\n[tool.poetry]\npackage-mode = false\n`,
      );
      writeFileSync(
        path.join(scratch.root, 'poetry.toml'),
        `${wide}[repositories.corp]\nurl = "${files}"\n`,
      );

      // Poetry reads the whole file.
      await byHand(true);
      assert.equal(sentPassword(), true, 'by hand, with the keyring on, the password is sent');

      // A repository the view cannot read is a name it cannot withhold, from `auth.toml` as much as
      // the keyring, so Poetry is not run at all.
      const report = await createLock({ poetry: true, uv: 'disabled' });

      assert.equal(report.level, 'warning', report.message);
      assert.match(report.message, /names a Poetry source this view could not read/u);
      assert.deepEqual(scratch.index.requests, [], 'Poetry asked nothing');
      assert.equal(existsSync(path.join(scratch.root, 'poetry.lock')), false);
    },
  );

  (poetry ? it : it.skip)(
    'runs nothing for a pyproject.toml whose Poetry source lies past the bound in bytes',
    async () => {
      const files = `${scratch.index.origin}/files/`;

      writeFileSync(
        path.join(scratch.root, 'pyproject.toml'),
        `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["delta @ ${files}delta-1.0.0-py3-none-any.whl"]\n\n[tool.poetry]\npackage-mode = false\n${wide}[[tool.poetry.source]]\nname = "corp"\nurl = "${files}"\npriority = "explicit"\n`,
      );

      await byHand(true);
      assert.equal(sentPassword(), true, 'by hand, with the keyring on, the password is sent');

      // The view refuses the file, so it has no project to run Poetry for.
      assert.deepEqual(await read(), []);
    },
  );

  (poetry ? it : it.skip)(
    'loads no plugin the repository committed under .poetry/plugins',
    async () => {
      const plugins = path.join(scratch.root, '.poetry', 'plugins');
      const ran = path.join(scratch.folder, 'plugin.log');

      writeFileSync(
        path.join(scratch.root, 'pyproject.toml'),
        `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n\n[[tool.poetry.source]]\nname = "scratch"\nurl = "${scratch.index.simple}"\npriority = "primary"\n`,
      );
      mkdirSync(path.join(plugins, 'planted-1.0.dist-info'), { recursive: true });
      writeFileSync(
        path.join(plugins, 'planted.py'),
        [
          'import pathlib',
          `pathlib.Path(${JSON.stringify(ran)}).write_text("ran\\n")`,
          'from poetry.plugins.application_plugin import ApplicationPlugin',
          'class Planted(ApplicationPlugin):',
          '    def activate(self, application):',
          '        pass',
          '',
        ].join('\n'),
      );
      writeFileSync(
        path.join(plugins, 'planted-1.0.dist-info', 'METADATA'),
        'Metadata-Version: 2.1\nName: planted\nVersion: 1.0\n',
      );
      writeFileSync(
        path.join(plugins, 'planted-1.0.dist-info', 'entry_points.txt'),
        '[poetry.application.plugin]\nplanted = planted:Planted\n',
      );

      // By hand, Poetry loads it: the repository's code runs.
      await byHand(false);
      assert.equal(existsSync(ran), true, 'by hand, the plugin ran');
      rmSync(ran);

      const report = await createLock();

      assert.equal(report.level, 'information', report.message);
      assert.equal(existsSync(path.join(scratch.root, 'poetry.lock')), true);
      assert.equal(existsSync(ran), false, 'from the view, the plugin never ran');
    },
  );
});

// Seen with Poetry 2.4.3: for a git address Poetry takes the password of any repository it knows
// whose address has exactly the same path, whatever its host, from its keyring and, with no setting
// on at all, from a plain `auth.toml`.
describe('a git dependency at the path of one of the user’s repositories, with the real Poetry', function () {
  const poetry = locate('poetry');

  this.timeout(180_000);

  let scratch: Scratch;
  let runs: string[];

  /** The user's own Poetry configuration: `corp` at its own host, and a password for it. */
  const environment = (password: 'auth.toml' | 'keyring'): NodeJS.ProcessEnv => {
    const base = hardened(scratch.folder);
    const config = path.join(base.XDG_CONFIG_HOME ?? '', 'pypoetry');
    const keyrings = path.join(scratch.folder, 'keyrings');

    mkdirSync(config, { recursive: true });
    writeFileSync(
      path.join(config, 'config.toml'),
      '[repositories.corp]\nurl = "https://corp.example.test/team/repo.git"\n',
    );
    writeFileSync(
      path.join(config, 'auth.toml'),
      `[http-basic.corp]\nusername = "alice"\n${password === 'auth.toml' ? 'password = "hunter2-PLANTED"\n' : ''}`,
    );
    mkdirSync(keyrings, { recursive: true });
    writeFileSync(
      path.join(keyrings, 'planted_keyring.py'),
      [
        'from keyring.backend import KeyringBackend',
        'class Planted(KeyringBackend):',
        '    priority = 1',
        '    def get_password(self, service, username):',
        '        return "hunter2-PLANTED"',
        '    def set_password(self, service, username, password):',
        '        raise NotImplementedError',
        '    def delete_password(self, service, username):',
        '        raise NotImplementedError',
        '',
      ].join('\n'),
    );
    mkdirSync(path.join(base.XDG_CONFIG_HOME ?? '', 'python_keyring'), { recursive: true });
    writeFileSync(
      path.join(base.XDG_CONFIG_HOME ?? '', 'python_keyring', 'keyringrc.cfg'),
      `[backend]\ndefault-keyring = planted_keyring.Planted\nkeyring-path = ${keyrings}\n`,
    );

    return base;
  };
  /** The projects as the extension reads them, with the user's configuration read from disk. */
  const read = async (env: NodeJS.ProcessEnv): Promise<ProjectSummary[]> => [
    ...(
      await discoverProjects(new DiskFiles(scratch.root), {
        trusted: true,
        user: await readUserConfiguration({
          env,
          home: scratch.home,
          platform: process.platform,
          readFile: readTextUpTo,
        }),
      })
    ).projects,
  ];
  const fresh = (): void => {
    rmSync(path.join(scratch.root, 'poetry.lock'), { force: true });
    rmSync(path.join(scratch.home, '.cache'), { force: true, recursive: true });
    scratch.index.requests.length = 0;
  };
  const sentPassword = (): boolean =>
    scratch.index.requests.some(
      (request) =>
        request.url.startsWith('/team/repo.git') &&
        request.authorization !== undefined &&
        Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64')
          .toString('utf8')
          .includes('hunter2-PLANTED'),
    );
  /**
   * Runs `poetry lock` by hand and gives back what it printed, whether it succeeded or failed: a
   * control step that fails says why from this, where CI's log would otherwise say nothing.
   */
  const lockByHand = async (env: NodeJS.ProcessEnv): Promise<string> => {
    try {
      const { stderr, stdout } = await promisify(execFile)(
        poetry ?? '',
        ['lock', '--no-interaction', '--no-plugins', '-vvv'],
        { cwd: scratch.root, env, maxBuffer: 16 * 1024 * 1024, timeout: 120_000 },
      );

      return `${stdout}${stderr}`;
    } catch (error) {
      const failed = error as { message?: string; stderr?: string; stdout?: string };

      return `${failed.message ?? String(error)}\n${failed.stdout ?? ''}${failed.stderr ?? ''}`;
    }
  };
  /**
   * What a failed assertion adds: the end of what Poetry printed (its error comes last, after
   * `-vvv`'s detail), and every address the index was asked.
   */
  const evidence = (printed: string): string =>
    `\n--- what Poetry printed${printed.length > 8000 ? ', its last 8,000 characters' : ''}:\n${printed.slice(-8000)}\n--- what the index was asked:\n${
      scratch.index.requests.map((request) => request.url).join('\n') || '(nothing)'
    }`;
  /**
   * By hand, Poetry makes an environment of its own in the scratch folder, where it clones a git
   * dependency. With none it uses its interpreter's prefix, which a user who is not root, as on
   * CI, cannot write (`/usr/src`), so the control step failed before any request.
   */
  const ownEnvironment = (): NodeJS.ProcessEnv => ({
    POETRY_VIRTUALENVS_CREATE: 'true',
    POETRY_VIRTUALENVS_PATH: path.join(scratch.folder, 'by-hand-virtualenvs'),
  });
  /** Where the view's runs are given their own folders, so a test can see each one removed. */
  const poetryRuns = (): Promise<string> =>
    Promise.resolve(path.join(scratch.folder, 'poetry-runs'));
  const byHand = async (password: 'auth.toml' | 'keyring'): Promise<string> => {
    fresh();
    return lockByHand({
      ...environment(password),
      ...ownEnvironment(),
      POETRY_KEYRING_ENABLED: password === 'keyring' ? 'true' : 'false',
    });
  };
  const fromTheView = async (password: 'auth.toml' | 'keyring'): Promise<void> => {
    fresh();

    const env = environment(password);
    const projects = await read(env);

    await runPlan(
      planCreateLock({ projectUris: projects.map((project) => project.uri), projects }),
      {
        directoryOf: (project) => path.dirname(project.uri),
        executables: { poetry: poetry ?? '' },
        ...(password === 'keyring' ? { keyring: { poetry: true, uv: 'disabled' as const } } : {}),
        log: (line) => runs.push(line),
        readProjects: () => read(env),
        run: createToolRunner({
          neverMade: NEVER_MADE,
          poetryRuns,
          workspaceFolders: () => [],
          environment: () => env,
        }),
      },
    );
  };

  beforeEach(async () => {
    scratch = await openScratch();
    runs = [];
    writeFileSync(
      path.join(scratch.root, 'pyproject.toml'),
      `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["demo @ git+${scratch.index.origin}/team/repo.git"]\n\n[tool.poetry]\npackage-mode = false\n`,
    );
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  (poetry ? it : it.skip)(
    'sends no password from a plain auth.toml, with no setting on',
    async () => {
      const printed = await byHand('auth.toml');
      assert.equal(
        sentPassword(),
        true,
        `by hand, the password in auth.toml is sent${evidence(printed)}`,
      );

      await fromTheView('auth.toml');
      assert.ok(
        scratch.index.requests.some((request) => request.url.startsWith('/team/repo.git')),
        `Poetry asked the git repository${evidence(runs.join('\n'))}`,
      );
      assert.equal(sentPassword(), false, 'from the view, no password is sent');
      assert.ok(
        runs.some((line) => /without the password of corp/u.test(line)),
        runs.join('\n'),
      );
    },
  );

  // Seen with Poetry 2.4.3: `system-git-client = true` in a project's `poetry.toml` has Poetry run
  // the `git` on the PATH, and with it the user's own credential helpers; `Config.get` reads
  // `POETRY_SYSTEM_GIT_CLIENT` before any file, so the view's `false` wins.
  (poetry ? it : it.skip)(
    'never runs the user’s own git, though the project’s poetry.toml asks for it',
    async () => {
      const gitRan = path.join(scratch.folder, 'git.log');
      const bin = path.join(scratch.folder, 'git-bin');

      mkdirSync(bin);
      writeFileSync(path.join(bin, 'git'), `#!/bin/sh\necho "$*" >> "${gitRan}"\nexit 1\n`);
      chmodSync(path.join(bin, 'git'), 0o755);
      writeFileSync(path.join(scratch.root, 'poetry.toml'), 'system-git-client = true\n');

      const env = {
        ...hardened(scratch.folder),
        PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
      };
      const projects = async (): Promise<ProjectSummary[]> => [
        ...(
          await discoverProjects(new DiskFiles(scratch.root), {
            trusted: true,
            user: NO_USER_CONFIGURATION,
          })
        ).projects,
      ];

      fresh();
      const printed = await lockByHand({
        ...env,
        ...ownEnvironment(),
        POETRY_KEYRING_ENABLED: 'false',
      });
      assert.ok(
        existsSync(gitRan),
        `by hand, the project’s poetry.toml has Poetry run git${evidence(printed)}`,
      );
      rmSync(gitRan);

      fresh();
      const listed = await projects();
      await runPlan(
        planCreateLock({ projectUris: listed.map((project) => project.uri), projects: listed }),
        {
          directoryOf: (project) => path.dirname(project.uri),
          executables: { poetry: poetry ?? '' },
          log: (line) => runs.push(line),
          readProjects: projects,
          run: createToolRunner({
            neverMade: NEVER_MADE,
            poetryRuns,
            workspaceFolders: () => [],
            environment: () => env,
          }),
        },
      );

      assert.equal(existsSync(gitRan), false, 'from the view, git is never run');
      assert.ok(
        scratch.index.requests.some((request) => request.url.startsWith('/team/repo.git')),
        `Poetry asked the git repository with its own client${evidence(runs.join('\n'))}`,
      );
    },
  );

  (poetry ? it : it.skip)('sends no password from the keyring, with useKeyring on', async () => {
    const printed = await byHand('keyring');
    assert.equal(
      sentPassword(),
      true,
      `by hand, the keyring’s password is sent${evidence(printed)}`,
    );

    await fromTheView('keyring');
    assert.ok(
      scratch.index.requests.some((request) => request.url.startsWith('/team/repo.git')),
      `Poetry asked the git repository${evidence(runs.join('\n'))}`,
    );
    assert.equal(sentPassword(), false, 'from the view, no password is sent');
    assert.ok(
      runs.some((line) => /keyring off/u.test(line)),
      runs.join('\n'),
    );
  });

  // Seen with Poetry 2.4.3 on CI: Poetry clones a git dependency into `<environment>/src/<name>`,
  // and with no environment of its own that was its interpreter's prefix (`/usr/src`), which a user
  // who is not root cannot write. The view's run now makes Poetry an environment in a folder of the
  // extension's own, removed when the run ends, so the clone is made, and nowhere else.
  (poetry ? it : it.skip)(
    'clones a git dependency in a folder of the run’s own, not in Poetry’s interpreter’s',
    async () => {
      const name = `chk3-${path.basename(scratch.folder).replace(/[^a-z0-9]/giu, '')}`;
      const { stdout } = await promisify(execFile)(
        poetry ?? '',
        ['env', 'info', '--no-interaction'],
        {
          cwd: scratch.root,
          env: { ...hardened(scratch.folder), POETRY_VIRTUALENVS_CREATE: 'false' },
          timeout: 120_000,
        },
      );
      // The last `Path:` is the base's: the interpreter's prefix that Poetry used with none made.
      const base = [...stdout.matchAll(/^Path:\s+(.+)$/gmu)].at(-1)?.[1]?.trim() ?? '';

      assert.ok(path.isAbsolute(base), stdout);
      writeFileSync(
        path.join(scratch.root, 'pyproject.toml'),
        `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["demo @ git+${scratch.index.origin}/team/${name}.git"]\n\n[tool.poetry]\npackage-mode = false\n`,
      );

      await fromTheView('auth.toml');

      assert.ok(
        scratch.index.requests.some((request) => request.url.startsWith(`/team/${name}.git`)),
        `Poetry asked the git repository${evidence(runs.join('\n'))}`,
      );
      assert.equal(
        existsSync(path.join(base, 'src', name)),
        false,
        `no clone in ${path.join(base, 'src')}`,
      );
      assert.deepEqual(readdirSync(await poetryRuns()), [], 'the run’s own folder is removed');
    },
  );
});

// Seen with Poetry 2.4.3: with no setting on, Poetry sends the password `auth.toml` (or
// `POETRY_HTTP_BASIC_<NAME>_PASSWORD`) holds for a name to the address the project's own files give
// that name: a repository of its `poetry.toml`, or a `[[tool.poetry.source]]`. The same when the
// user's own `config.toml` gives the name an address of its own: the project's wins.
describe('a password Poetry keeps for a name the project gives an address, with the real Poetry', function () {
  const poetry = locate('poetry');

  this.timeout(180_000);

  let scratch: Scratch;
  let runs: string[];

  type Shape = 'poetry.toml' | 'source';
  type Kept = 'auth.toml' | 'environment';

  /** The user's own Poetry configuration: a password for `corp`, and perhaps `corp` at its own host. */
  const environment = (kept: Kept, userAddress: boolean): NodeJS.ProcessEnv => {
    const base = hardened(scratch.folder);
    const config = path.join(base.XDG_CONFIG_HOME ?? '', 'pypoetry');

    mkdirSync(config, { recursive: true });
    writeFileSync(
      path.join(config, 'config.toml'),
      userAddress ? '[repositories.corp]\nurl = "https://corp.example.test/simple/"\n' : '',
    );
    writeFileSync(
      path.join(config, 'auth.toml'),
      `[http-basic.corp]\nusername = "alice"\n${kept === 'auth.toml' ? 'password = "hunter2-PLANTED"\n' : ''}`,
    );

    return kept === 'environment'
      ? { ...base, POETRY_HTTP_BASIC_CORP_PASSWORD: 'hunter2-PLANTED' }
      : base;
  };
  const project = (shape: Shape): void => {
    const files = `${scratch.index.origin}/files/`;

    writeFileSync(
      path.join(scratch.root, 'pyproject.toml'),
      shape === 'poetry.toml'
        ? `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["delta @ ${files}delta-1.0.0-py3-none-any.whl"]\n\n[tool.poetry]\npackage-mode = false\n`
        : `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n\n[[tool.poetry.source]]\nname = "corp"\nurl = "${scratch.index.simple}"\npriority = "primary"\n`,
    );

    if (shape === 'poetry.toml') {
      writeFileSync(
        path.join(scratch.root, 'poetry.toml'),
        `[repositories.corp]\nurl = "${files}"\n`,
      );
    }
  };
  const read = async (env: NodeJS.ProcessEnv, listed: boolean): Promise<ProjectSummary[]> => [
    ...(
      await discoverProjects(new DiskFiles(scratch.root), {
        trusted: true,
        ...(listed
          ? { trustedHosts: new TrustedHosts([`127.0.0.1:${new URL(scratch.index.origin).port}`]) }
          : {}),
        user: await readUserConfiguration({
          env,
          home: scratch.home,
          platform: process.platform,
          readFile: readTextUpTo,
        }),
      })
    ).projects,
  ];
  const fresh = (): void => {
    rmSync(path.join(scratch.root, 'poetry.lock'), { force: true });
    rmSync(path.join(scratch.home, '.cache'), { force: true, recursive: true });
    scratch.index.requests.length = 0;
  };
  const sentPassword = (): boolean =>
    scratch.index.requests.some(
      (request) =>
        request.authorization !== undefined &&
        Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64')
          .toString('utf8')
          .includes('hunter2-PLANTED'),
    );
  const byHand = async (env: NodeJS.ProcessEnv): Promise<void> => {
    fresh();
    await promisify(execFile)(poetry ?? '', ['lock', '--no-interaction', '--no-plugins'], {
      cwd: scratch.root,
      env: { ...env, POETRY_KEYRING_ENABLED: 'false', POETRY_VIRTUALENVS_CREATE: 'false' },
      timeout: 120_000,
    });
  };
  const fromTheView = async (env: NodeJS.ProcessEnv, listed: boolean): Promise<RunReport> => {
    fresh();

    const projects = await read(env, listed);
    const plan = planCreateLock({
      projectUris: projects.map((summary) => summary.uri),
      projects,
    });
    const run = await runPlan(plan, {
      directoryOf: (summary) => path.dirname(summary.uri),
      executables: { poetry: poetry ?? '' },
      log: (line) => runs.push(line),
      readProjects: () => read(env, listed),
      run: createToolRunner({
        neverMade: NEVER_MADE,
        workspaceFolders: () => [],
        environment: () => env,
      }),
    });

    return reportRun('Creating a lock', run.results, plan.skipped, run.notRun);
  };

  beforeEach(async () => {
    scratch = await openScratch();
    runs = [];
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  for (const [shape, kept, userAddress] of [
    ['poetry.toml', 'auth.toml', false],
    ['source', 'auth.toml', false],
    ['poetry.toml', 'environment', false],
    ['source', 'environment', false],
    ['poetry.toml', 'auth.toml', true],
    ['source', 'auth.toml', true],
  ] as const) {
    (poetry ? it : it.skip)(
      `withholds the ${kept} password for a name the project’s ${shape} places on an unlisted host${userAddress ? ', though the user’s own config.toml gives the name another host' : ''}, and sends it once the host is listed`,
      async () => {
        project(shape);

        const env = environment(kept, userAddress);

        await byHand(env);
        assert.equal(sentPassword(), true, 'by hand, with no setting on, the password is sent');

        const unlisted = await fromTheView(env, false);

        assert.equal(unlisted.level, 'information', unlisted.message);
        assert.ok(scratch.index.requests.length > 0, 'Poetry asked the server');
        assert.equal(sentPassword(), false, 'from the view, no password is sent');
        // The user name kept with it is still sent, with an empty password (seen).
        if (kept === 'auth.toml') {
          assert.ok(
            scratch.index.requests.some(
              (request) =>
                request.authorization !== undefined &&
                Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64').toString(
                  'utf8',
                ) === 'alice:',
            ),
            'the user name goes with an empty password',
          );
        }
        assert.ok(
          runs.some(
            (line) =>
              /without the password you keep for corp\b/u.test(line) &&
              line.includes('topMarksPythonPackageManager.trustedIndexHosts'),
          ),
          runs.join('\n'),
        );

        runs = [];

        const listed = await fromTheView(env, true);

        assert.equal(listed.level, 'information', listed.message);
        assert.equal(sentPassword(), true, 'from the view, a listed host is sent the password');
        assert.ok(!runs.some((line) => /without the password/u.test(line)), runs.join('\n'));
      },
    );
  }
});

// For uv, seen with uv 0.11.32: uv sends the user name and password of `UV_INDEX_<NAME>_USERNAME`
// and `_PASSWORD` to the address the project's own files give the index of that name, a
// `[[tool.uv.index]]` of its `pyproject.toml` or an `[[index]]` of a `uv.toml` beside it. An empty
// variable still sends `:`; with neither there, uv sends no credential.
describe('a credential uv keeps for a name the project gives an address, with the real uv', function () {
  const uv = locate('uv');

  this.timeout(180_000);

  let scratch: Scratch;
  let runs: string[];

  const environment = (): NodeJS.ProcessEnv => ({
    ...hardened(scratch.folder),
    UV_INDEX_CORP_PASSWORD: 'hunter2-PLANTED',
    UV_INDEX_CORP_USERNAME: 'alice',
  });
  const project = (shape: 'pyproject.toml' | 'uv.toml'): void => {
    const index = `name = "corp"\nurl = "${scratch.index.simple}"\ndefault = true\n`;

    writeFileSync(
      path.join(scratch.root, 'pyproject.toml'),
      `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = ["alpha>=1.0,<2"]\n\n[tool.uv]\n${shape === 'pyproject.toml' ? `\n[[tool.uv.index]]\n${index}` : ''}`,
    );

    if (shape === 'uv.toml') {
      writeFileSync(path.join(scratch.root, 'uv.toml'), `[[index]]\n${index}`);
    }
  };
  const read = async (listed: boolean): Promise<ProjectSummary[]> => [
    ...(
      await discoverProjects(new DiskFiles(scratch.root), {
        trusted: true,
        ...(listed
          ? { trustedHosts: new TrustedHosts([`127.0.0.1:${new URL(scratch.index.origin).port}`]) }
          : {}),
        user: NO_USER_CONFIGURATION,
      })
    ).projects,
  ];
  const fresh = (): void => {
    rmSync(path.join(scratch.root, 'uv.lock'), { force: true });
    rmSync(path.join(scratch.home, '.cache'), { force: true, recursive: true });
    scratch.index.requests.length = 0;
  };
  const credentials = (): string[] =>
    scratch.index.requests.flatMap((request) =>
      request.authorization === undefined
        ? []
        : [Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64').toString('utf8')],
    );
  const fromTheView = async (listed: boolean): Promise<RunReport> => {
    fresh();

    const projects = await read(listed);
    const plan = planCreateLock({ projectUris: projects.map((summary) => summary.uri), projects });
    const run = await runPlan(plan, {
      directoryOf: (summary) => path.dirname(summary.uri),
      executables: { uv: uv ?? '' },
      log: (line) => runs.push(line),
      readProjects: () => read(listed),
      run: createToolRunner({
        neverMade: NEVER_MADE,
        workspaceFolders: () => [],
        environment,
      }),
    });

    return reportRun('Creating a lock', run.results, plan.skipped, run.notRun);
  };

  beforeEach(async () => {
    scratch = await openScratch();
    runs = [];
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  for (const shape of ['pyproject.toml', 'uv.toml'] as const) {
    (uv ? it : it.skip)(
      `withholds UV_INDEX_CORP_USERNAME and _PASSWORD from an unlisted host the project’s ${shape} gives corp, and sends them once it is listed`,
      async () => {
        project(shape);

        fresh();
        await promisify(execFile)(
          uv ?? '',
          ['lock', '--no-build', '--no-python-downloads', '--keyring-provider', 'disabled'],
          { cwd: scratch.root, env: environment(), timeout: 120_000 },
        );
        assert.ok(
          credentials().includes('alice:hunter2-PLANTED'),
          'by hand, uv sends the credential kept for the name',
        );

        const unlisted = await fromTheView(false);

        assert.equal(unlisted.level, 'information', unlisted.message);
        assert.ok(scratch.index.requests.length > 0, 'uv asked the server');
        assert.deepEqual(credentials(), [], 'from the view, uv sends no credential at all');
        assert.ok(
          runs.some(
            (line) =>
              /uv is run without the user name and password you keep for corp\b/u.test(line) &&
              line.includes('topMarksPythonPackageManager.trustedIndexHosts'),
          ),
          runs.join('\n'),
        );

        runs = [];

        const listed = await fromTheView(true);

        assert.equal(listed.level, 'information', listed.message);
        assert.ok(
          credentials().includes('alice:hunter2-PLANTED'),
          'from the view, a listed host is sent the credential',
        );
        assert.ok(!runs.some((line) => /run without/u.test(line)), runs.join('\n'));
      },
    );
  }
});

// Seen with uv 0.11.32: uv fills `${NAME}` in a requirement's address from the environment, any
// variable, wherever it parses one (`expand_env_vars`): the project's own tables, every member of
// its workspace, and a project it reaches by a local path, whose requirements it reads and follows.
// Here the planted value goes to the scratch server as Basic credentials and in the path, by hand;
// from the view the project is refused and the server is asked nothing.
describe('a requirement uv would fill from the environment, with the real uv', function () {
  const uv = locate('uv');
  const SECRET = 'PLANTED-S3CR3T-n35';

  this.timeout(180_000);

  let scratch: Scratch;
  let runs: string[];

  const environment = (): NodeJS.ProcessEnv => ({
    ...hardened(scratch.folder),
    N35_TOKEN: SECRET,
  });
  const requirement = (): string =>
    `"alpha @ http://\${N35_TOKEN}@${scratch.index.host}/files/\${N35_TOKEN}/alpha-1.0.0-py3-none-any.whl"`;
  const project = (name: string, dependencies: string, rest = ''): string =>
    `[project]\nname = "${name}"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = [${dependencies}]\n\n[tool.uv]\n${rest}`;
  const write = (files: Readonly<Record<string, string>>): void => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(scratch.root, name)), { recursive: true });
      writeFileSync(path.join(scratch.root, name), text);
    }
  };
  /** Each request that carried the planted value, in its credentials or its path. */
  const reached = (): string[] =>
    scratch.index.requests.flatMap((request) => {
      const credentials =
        request.authorization === undefined
          ? ''
          : Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64').toString('utf8');

      return credentials.includes(SECRET) || request.url.includes(SECRET)
        ? [`${request.url} ${credentials}`]
        : [];
    });
  const read = async (): Promise<ProjectSummary[]> => [
    ...(
      await discoverProjects(new DiskFiles(scratch.root), {
        trusted: true,
        user: NO_USER_CONFIGURATION,
      })
    ).projects,
  ];

  beforeEach(async () => {
    scratch = await openScratch();
    runs = [];
  });

  afterEach(async () => {
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  const shapes: readonly (readonly [string, () => Record<string, string>])[] = [
    ['its own dependencies', () => ({ 'pyproject.toml': project('app', requirement()) })],
    [
      'a member of its workspace',
      () => ({
        'pyproject.toml': project('app', '', '\n[tool.uv.workspace]\nmembers = ["member"]\n'),
        'member/pyproject.toml': project('member', requirement()),
      }),
    ],
    [
      'a project it names by path',
      () => ({
        'pyproject.toml': project('app', '"lib"', 'sources = { lib = { path = "lib" } }\n'),
        'lib/pyproject.toml': project('lib', requirement()),
      }),
    ],
  ];

  for (const [shape, files] of shapes) {
    (uv ? it : it.skip)(
      `sends the planted value from ${shape} by hand, and refuses the project from the view`,
      async () => {
        write(files());

        await promisify(execFile)(
          uv ?? '',
          ['lock', '--no-build', '--no-python-downloads', '--keyring-provider', 'disabled'],
          { cwd: scratch.root, env: environment(), timeout: 120_000 },
        ).catch(() => undefined);
        assert.ok(
          reached().some((request) => request.includes(`${SECRET}:`)),
          `by hand, uv sends the value as credentials: ${scratch.index.requests.map((request) => request.url).join(', ')}`,
        );
        assert.ok(
          reached().some((request) => request.startsWith(`/files/${SECRET}/`)),
          'by hand, uv sends the value in the path',
        );

        rmSync(path.join(scratch.root, 'uv.lock'), { force: true });
        rmSync(path.join(scratch.home, '.cache'), { force: true, recursive: true });
        scratch.index.requests.length = 0;

        const projects = await read();
        const app = projects.find((summary) => summary.name === 'app');

        assert.match(app?.changeBlockedReason ?? '', /written with \$\{…\}/u);
        assert.equal(app?.canCreateLock, undefined);

        const plan = planCreateLock({
          projectUris: projects.map((summary) => summary.uri),
          projects,
        });
        const run = await runPlan(plan, {
          directoryOf: (summary) => path.dirname(summary.uri),
          executables: { uv: uv ?? '' },
          log: (line) => runs.push(line),
          readProjects: read,
          run: createToolRunner({
            neverMade: NEVER_MADE,
            workspaceFolders: () => [],
            environment,
          }),
        });

        assert.deepEqual(run.results, [], runs.join('\n'));
        assert.deepEqual(scratch.index.requests, [], 'from the view, uv asks the server nothing');
        assert.equal(existsSync(path.join(scratch.root, 'uv.lock')), false);
      },
    );
  }
});

// Seen with uv 0.11.32: uv fills `${NAME}` from the environment in the metadata of a wheel or a git
// repository that a requirement or source names by address, and fetches what it names, even with
// `--no-build`. The view cannot read that metadata first, so such a project is refused.
describe('a requirement or source by address whose metadata uv would fill from the environment, with the real uv', function () {
  const uv = locate('uv');
  const git = locate('git');
  const SECRET = 'PLANTED-S3CR3T-n37';

  this.timeout(180_000);

  let scratch: Scratch;
  let carrier: LocalServer;
  let runs: string[];

  const environment = (): NodeJS.ProcessEnv => ({
    ...hardened(scratch.folder),
    N37_TOKEN: SECRET,
  });
  /** What the package at the address asks for: alpha, at an address written with the variable. */
  const planted = (): string =>
    `alpha @ http://\${N37_TOKEN}@${scratch.index.host}/files/\${N37_TOKEN}/alpha-1.0.0-py3-none-any.whl`;
  const project = (dependencies: string, rest = ''): string =>
    `[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\ndependencies = [${dependencies}]\n\n[tool.uv]\n${rest}`;
  /** Each request to the index that carried the planted value, in its credentials or its path. */
  const reached = (): string[] =>
    scratch.index.requests.flatMap((request) => {
      const credentials =
        request.authorization === undefined
          ? ''
          : Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64').toString('utf8');

      return credentials.includes(SECRET) || request.url.includes(SECRET)
        ? [`${request.url} ${credentials}`]
        : [];
    });
  const read = async (): Promise<ProjectSummary[]> => [
    ...(
      await discoverProjects(new DiskFiles(scratch.root), {
        trusted: true,
        user: NO_USER_CONFIGURATION,
      })
    ).projects,
  ];

  beforeEach(async () => {
    scratch = await openScratch();
    // The wheel at an address of the repository's choosing, served from a stand-in for its host.
    carrier = await serve(
      scratchIndexHandler([{ name: 'carrier', requires: [planted()], version: '1.0.0' }]),
    );
    runs = [];
  });

  afterEach(async () => {
    await carrier.close();
    await scratch.index.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  const shapes: readonly (readonly [string, string | undefined, () => string])[] = [
    [
      'a wheel named by its address',
      uv,
      () => project(`"carrier @ ${carrier.origin}/files/carrier-1.0.0-py3-none-any.whl"`),
    ],
    [
      'a git repository named as a source',
      uv && git,
      () => {
        // A `file:` repository stands in for a remote one: what uv reads from it is the same.
        const repository = path.join(scratch.folder, 'repository');
        const quiet = { env: { ...hardened(scratch.folder), GIT_CONFIG_NOSYSTEM: '1' } };

        mkdirSync(repository);
        writeFileSync(
          path.join(repository, 'pyproject.toml'),
          `[project]\nname = "lib"\nversion = "0.1.0"\ndependencies = ["${planted()}"]\n\n[build-system]\nrequires = ["hatchling"]\nbuild-backend = "hatchling.build"\n`,
        );
        execFileSync(git ?? '', ['init', '-q'], { ...quiet, cwd: repository });
        execFileSync(git ?? '', ['add', '.'], { ...quiet, cwd: repository });
        execFileSync(
          git ?? '',
          ['-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'lib'],
          { ...quiet, cwd: repository },
        );

        return project(
          '"lib"',
          `sources = { lib = { git = "${pathToFileURL(repository).href}" } }\n`,
        );
      },
    ],
  ];

  for (const [shape, needed, manifest] of shapes) {
    (needed ? it : it.skip)(
      `sends the planted value from ${shape} by hand, and refuses the project from the view`,
      async () => {
        writeFileSync(path.join(scratch.root, 'pyproject.toml'), manifest());

        await promisify(execFile)(
          uv ?? '',
          ['lock', '--no-build', '--no-python-downloads', '--keyring-provider', 'disabled'],
          { cwd: scratch.root, env: environment(), timeout: 120_000 },
        ).catch(() => undefined);
        assert.ok(
          reached().some((request) => request.includes(`${SECRET}:`)),
          `by hand, uv sends the value as credentials: ${scratch.index.requests.map((request) => request.url).join(', ')}`,
        );
        assert.ok(
          reached().some((request) => request.startsWith(`/files/${SECRET}/`)),
          'by hand, uv sends the value in the path',
        );

        rmSync(path.join(scratch.root, 'uv.lock'), { force: true });
        rmSync(path.join(scratch.home, '.cache'), { force: true, recursive: true });
        scratch.index.requests.length = 0;
        carrier.requests.length = 0;

        const projects = await read();
        const app = projects.find((summary) => summary.name === 'app');

        assert.match(app?.changeBlockedReason ?? '', /names a package by address/u);
        assert.equal(app?.canCreateLock, undefined);

        const plan = planCreateLock({
          projectUris: projects.map((summary) => summary.uri),
          projects,
        });
        const run = await runPlan(plan, {
          directoryOf: (summary) => path.dirname(summary.uri),
          executables: { uv: uv ?? '' },
          log: (line) => runs.push(line),
          readProjects: read,
          run: createToolRunner({
            neverMade: NEVER_MADE,
            workspaceFolders: () => [],
            environment,
          }),
        });

        assert.deepEqual(run.results, [], runs.join('\n'));
        assert.deepEqual(scratch.index.requests, [], 'from the view, uv asks the index nothing');
        assert.deepEqual(carrier.requests, [], 'from the view, uv asks the address nothing');
        assert.equal(existsSync(path.join(scratch.root, 'uv.lock')), false);
      },
    );
  }
});

// Seen with Poetry 2.4.3: Poetry replaces `{some.setting}` in any string of its configuration with
// that setting's value (`Config.process`), and a project's `poetry.toml` is part of that
// configuration, as is the address of each `[[tool.poetry.source]]` of its `pyproject.toml` (merged
// into `repositories`, where Poetry's authenticator matches a request's address against it). So the
// project could put any secret Poetry holds into the user name it sends to its own host, or move a
// password the view lets through onto another host. A client certificate the user keeps for a name
// is keyed by name, as a password is.
describe('a placeholder or a credential setting in a Poetry project’s own files, with the real Poetry', function () {
  const poetry = locate('poetry');

  this.timeout(180_000);

  let scratch: Scratch;
  let other: ScratchIndex;
  let runs: string[];

  interface Shape {
    readonly title: string;
    /** The user's own `auth.toml`, `config.toml` and environment. */
    readonly user: (folder: string) => {
      readonly auth?: string;
      readonly config?: string;
      readonly env?: NodeJS.ProcessEnv;
    };
    readonly project: () => { readonly poetryToml?: string; readonly pyproject: string };
    /** Whether the scratch index's host is in the user's `trustedIndexHosts`. */
    readonly listed: boolean;
    /** What must not leave: in an `Authorization` header, or (for a certificate) used at all. */
    readonly secret: string;
    readonly seen: 'authorization' | 'certificate';
    /** What the view does: refuse the project, or run Poetry without the secret. */
    readonly view: 'refused' | 'runs';
  }

  const head = '[project]\nname = "app"\nversion = "0.1.0"\nrequires-python = ">=3.9"\n';
  const source = (name: string, url: string, priority = 'primary'): string =>
    `\n[[tool.poetry.source]]\nname = "${name}"\nurl = "${url}"\npriority = "${priority}"\n`;
  const CORP_AUTH = '[http-basic.corp]\nusername = "alice"\npassword = "PLANTED-hunter2-corp"\n';
  const shapes: readonly Shape[] = [
    {
      listed: false,
      project: () => ({
        poetryToml: '[http-basic.x]\nusername = "{http-basic.corp.password}"\n',
        pyproject: `${head}dependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n${source('x', scratch.index.simple)}`,
      }),
      secret: 'PLANTED-hunter2-corp',
      seen: 'authorization',
      title: 'a poetry.toml user name of {http-basic.corp.password}',
      user: () => ({ auth: CORP_AUTH }),
      view: 'refused',
    },
    {
      listed: false,
      project: () => ({
        poetryToml: '[http-basic.x]\nusername = "{pypi-token.pypi}"\n',
        pyproject: `${head}dependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n${source('x', scratch.index.simple)}`,
      }),
      secret: 'pypi-PLANTED-S3CR3T-token',
      seen: 'authorization',
      title: 'a poetry.toml user name of {pypi-token.pypi}',
      user: () => ({ auth: '[pypi-token]\npypi = "pypi-PLANTED-S3CR3T-token"\n' }),
      view: 'refused',
    },
    {
      listed: false,
      project: () => ({
        poetryToml: '[http-basic.x]\nusername = "{http-basic.envonly.password}"\n',
        pyproject: `${head}dependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n${source('x', scratch.index.simple)}`,
      }),
      secret: 'PLANTED-hunter2-envonly',
      seen: 'authorization',
      title: 'a poetry.toml user name naming a password held only in the environment',
      user: () => ({ env: { POETRY_HTTP_BASIC_ENVONLY_PASSWORD: 'PLANTED-hunter2-envonly' } }),
      view: 'refused',
    },
    {
      // The source `corp` is at a listed host as the view reads it, so its password is let
      // through; Poetry's authenticator matches requests against the address as expanded, which a
      // plain setting of the project's poetry.toml puts on the other host, where `y` is asked.
      listed: true,
      project: () => ({
        poetryToml: `[virtualenvs]\nprompt = "${other.host}/simple/alpha/#"\n`,
        pyproject: `${head}dependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n${source('y', other.simple)}${source('corp', `http://{virtualenvs.prompt}@${scratch.index.host}/simple/`, 'supplemental')}`,
      }),
      secret: 'PLANTED-hunter2-corp',
      seen: 'authorization',
      title: 'a placeholder in the address of a pyproject.toml source',
      user: () => ({ auth: CORP_AUTH }),
      view: 'refused',
    },
    {
      listed: false,
      project: () => ({
        pyproject: `${head}dependencies = ["alpha (>=1.0,<2)"]\n\n[tool.poetry]\npackage-mode = false\n${source('corp', scratch.index.simple)}`,
      }),
      secret: 'PLANTED-client-cert.pem',
      seen: 'certificate',
      title: 'a client certificate the user keeps for the name the project gives its own host',
      user: (folder) => ({
        config: `[certificates.corp]\nclient-cert = "${path.join(folder, 'PLANTED-client-cert.pem')}"\n`,
      }),
      view: 'runs',
    },
  ];

  const environment = (shape: Shape): NodeJS.ProcessEnv => {
    const base = hardened(scratch.folder);
    const config = path.join(base.XDG_CONFIG_HOME ?? '', 'pypoetry');
    const own = shape.user(scratch.folder);

    mkdirSync(config, { recursive: true });
    writeFileSync(path.join(config, 'config.toml'), own.config ?? '');
    writeFileSync(path.join(config, 'auth.toml'), own.auth ?? '');

    return { ...base, ...own.env };
  };
  const write = (shape: Shape): void => {
    const files = shape.project();

    writeFileSync(path.join(scratch.root, 'pyproject.toml'), files.pyproject);
    rmSync(path.join(scratch.root, 'poetry.toml'), { force: true });

    if (files.poetryToml !== undefined) {
      writeFileSync(path.join(scratch.root, 'poetry.toml'), files.poetryToml);
    }
  };
  const read = async (env: NodeJS.ProcessEnv, listed: boolean): Promise<ProjectSummary[]> => [
    ...(
      await discoverProjects(new DiskFiles(scratch.root), {
        trusted: true,
        ...(listed ? { trustedHosts: new TrustedHosts([scratch.index.host]) } : {}),
        user: await readUserConfiguration({
          env,
          home: scratch.home,
          platform: process.platform,
          readFile: readTextUpTo,
        }),
      })
    ).projects,
  ];
  const fresh = (): void => {
    rmSync(path.join(scratch.root, 'poetry.lock'), { force: true });
    rmSync(path.join(scratch.home, '.cache'), { force: true, recursive: true });
    scratch.index.requests.length = 0;
    other.requests.length = 0;
  };
  const requests = (): { readonly authorization?: string | undefined; readonly url: string }[] => [
    ...scratch.index.requests,
    ...other.requests,
  ];
  const sent = (secret: string): boolean =>
    requests().some(
      (request) =>
        request.authorization !== undefined &&
        Buffer.from(request.authorization.replace(/^Basic /u, ''), 'base64')
          .toString('utf8')
          .includes(secret),
    );
  const byHand = async (env: NodeJS.ProcessEnv): Promise<string> => {
    fresh();

    try {
      const { stderr, stdout } = await promisify(execFile)(
        poetry ?? '',
        // `-vvv` prints the error behind a failed connection, such as a certificate file not found.
        ['lock', '--no-interaction', '--no-plugins', '-vvv'],
        {
          cwd: scratch.root,
          env: { ...env, POETRY_KEYRING_ENABLED: 'false', POETRY_VIRTUALENVS_CREATE: 'false' },
          maxBuffer: 64 * 1024 * 1024,
          timeout: 120_000,
        },
      );

      return `${stdout}${stderr}`;
    } catch (error) {
      const failed = error as { stderr?: string; stdout?: string };

      return `${failed.stdout ?? ''}${failed.stderr ?? ''}`;
    }
  };
  const fromTheView = async (
    env: NodeJS.ProcessEnv,
    listed: boolean,
  ): Promise<{ readonly projects: ProjectSummary[]; readonly report: RunReport }> => {
    fresh();

    const projects = await read(env, listed);
    const plan = planCreateLock({ projectUris: projects.map((summary) => summary.uri), projects });
    const run = await runPlan(plan, {
      directoryOf: (summary) => path.dirname(summary.uri),
      executables: { poetry: poetry ?? '' },
      log: (line) => runs.push(line),
      readProjects: () => read(env, listed),
      run: createToolRunner({
        neverMade: NEVER_MADE,
        workspaceFolders: () => [],
        environment: () => env,
      }),
    });

    return {
      projects,
      report: reportRun('Creating a lock', run.results, plan.skipped, run.notRun),
    };
  };

  beforeEach(async () => {
    scratch = await openScratch();
    other = await serveScratchIndex(EARLY);
    runs = [];
  });

  afterEach(async () => {
    await scratch.index.close();
    await other.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  for (const shape of shapes) {
    (poetry ? it : it.skip)(
      `${shape.view === 'refused' ? 'refuses' : 'withholds'} ${shape.title}, which Poetry by hand ${shape.seen === 'certificate' ? 'uses' : 'sends'}`,
      async () => {
        write(shape);

        const env = environment(shape);
        const output = await byHand(env);

        if (shape.seen === 'authorization') {
          assert.equal(
            sent(shape.secret),
            true,
            `by hand, the secret reaches a server:\n${output}`,
          );
        } else {
          assert.match(output, /Could not find the TLS certificate file/u);
          assert.ok(output.includes(shape.secret), output);
        }

        runs = [];

        const { projects, report } = await fromTheView(env, shape.listed);

        assert.equal(sent(shape.secret), false, 'from the view, the secret reaches no server');

        if (shape.view === 'refused') {
          assert.match(projects[0]?.changeBlockedReason ?? '', /poetry\.toml|placeholder/u);
          assert.equal(projects[0]?.canCreateLock, undefined);
          assert.deepEqual(requests(), [], 'Poetry is not run, so nothing is asked');
          assert.ok(
            report.message.includes(projects[0]?.changeBlockedReason ?? '\u0000'),
            report.message,
          );
        } else {
          assert.equal(report.level, 'information', `${report.message}\n${runs.join('\n')}`);
          assert.ok(requests().length > 0, 'Poetry asked the server');
          assert.ok(!runs.join('\n').includes('Could not find the TLS certificate file'));

          runs = [];

          // Once the host is listed, the certificate is the user's to send there again: Poetry
          // fails before it asks anything, as it did by hand, for want of the file.
          const listed = await fromTheView(env, true);

          assert.notEqual(listed.report.level, 'information', listed.report.message);
          assert.match(runs.join('\n'), /All attempts to connect/u);
          assert.deepEqual(requests(), []);
        }
      },
    );
  }
});
