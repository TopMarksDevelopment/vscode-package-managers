import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { findOnPath, isExecutableFile } from '../../../../src/family/extension/executable';
import { createFetchHttpClient } from '../../../../src/family/extension/http';
import type { Plan } from '../extension/changePlan';
import { planConsolidate, planInstall, planUninstall, planUpdate } from '../extension/changePlan';
import type { RunReport, WorkspaceRead } from '../extension/changeRun';
import { reportRun, runPlan } from '../extension/changeRun';
import type { PackageLookup } from '../extension/installedPackages';
import { buildInstalledPackages } from '../extension/installedPackages';
import { checkPackages, planLookups } from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import { createPubRunner } from '../extension/pubRunner';
import { PubRepositories } from '../extension/repository';
import { defaultRepositoryOf } from '../extension/routes';
import { flutterAllowsVersion, sdkAllowsVersion } from '../extension/updates';
import type { InstalledPackage } from '../shared/model';
import { filesFromDisk } from './support/files';
import { describeWithDart } from './support/requireDart';
import type { ScratchRepository } from './support/scratchRepository';
import { serveScratchRepository } from './support/scratchRepository';

/*
 * The Dart manager's changes run against the real Dart, offline: a server on this machine serves a
 * pub repository written into a folder here, every package is written for the purpose, the home,
 * the pub cache and the configuration folders are scratch ones, and a proxy that refuses everything
 * stands between pub and anything that is not 127.0.0.1. What pub leaves on disk is read back by
 * the manager's own readers. Skipped when there is no `dart` on the PATH, unless `REQUIRE_DART=1`, which CI's Linux job sets
 * and which makes that a failure.
 */

const dart = findOnPath('dart', {
  workspaceFolders: [],
  environment: process.env,
  isFile: isExecutableFile,
  platform: process.platform,
  windowsExtensions: ['.exe'],
});

const run = promisify(execFile);
const http = createFetchHttpClient('top-marks-dart-package-manager/test');

interface Scratch {
  readonly folder: string;
  readonly marker: string;
  readonly repository: ScratchRepository;
  readonly root: string;
}

/** The environment of every run here: nothing of the developer's, nothing beyond this machine. */
function hardened(folder: string, hostedUrl: string): NodeJS.ProcessEnv {
  const home = path.join(folder, 'home');
  const kept = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:PUB_|FLUTTER_|DART_|.*_PROXY$)/iu.test(name),
    ),
  );

  mkdirSync(home, { recursive: true });

  return {
    ...kept,
    APPDATA: home,
    HOME: home,
    HTTPS_PROXY: 'http://127.0.0.1:9',
    HTTP_PROXY: 'http://127.0.0.1:9',
    NO_PROXY: '127.0.0.1',
    PUB_CACHE: path.join(folder, 'cache'),
    PUB_HOSTED_URL: hostedUrl,
    USERPROFILE: home,
    XDG_CONFIG_HOME: path.join(home, '.config'),
    http_proxy: 'http://127.0.0.1:9',
    https_proxy: 'http://127.0.0.1:9',
    no_proxy: '127.0.0.1',
  };
}

describeWithDart(dart, 'the Dart manager’s changes, with the real Dart', function () {
  this.timeout(240_000);

  let scratch: Scratch;

  before(async () => {
    const folder = mkdtempSync(path.join(tmpdir(), 'top marks dart changes '));
    const marker = path.join(folder, 'hook-ran');

    mkdirSync(path.join(folder, 'repository'));
    mkdirSync(path.join(folder, 'ws'));

    const repository = await serveScratchRepository(path.join(folder, 'repository'), [
      { name: 'alpha', version: '1.0.0' },
      { name: 'alpha', version: '1.1.0' },
      { name: 'alpha', version: '2.0.0' },
      { name: 'beta', version: '1.0.0' },
      { name: 'beta', retracted: true, version: '1.2.0' },
      { name: 'beta', version: '2.0.0' },
      { name: 'gamma', version: '1.0.0' },
      { name: 'gamma', version: '1.5.0' },
      // A package from before Dart 3, null-safe: pub reads `<3.0.0` as `<4.0.0` for it.
      { name: 'old', sdk: '>=2.12.0 <3.0.0', version: '1.0.0' },
      // One from before null safety, which no Dart 3 takes.
      { name: 'older', sdk: '>=2.10.0 <3.0.0', version: '1.0.0' },
      // A Flutter package whose upper bound pub ignores.
      { flutter: '>=1.0.0 <2.0.0', name: 'flut', version: '1.0.0' },
      {
        files: {
          'hook/build.dart': `import 'dart:io';\n\nvoid main(List<String> args) {\n  File(${JSON.stringify(marker)}).writeAsStringSync('ran');\n}\n`,
          'lib/hooked.dart': 'const hooked = 1;\n',
        },
        name: 'hooked',
        version: '1.0.0',
      },
      {
        files: {
          'hook/build.dart': `import 'dart:io';\n\nvoid main(List<String> args) {\n  File(${JSON.stringify(marker)}).writeAsStringSync('ran');\n}\n`,
          'lib/hooked.dart': 'const hooked = 2;\n',
        },
        name: 'hooked',
        version: '1.1.0',
      },
    ]);

    scratch = { folder, marker, repository, root: path.join(folder, 'ws') };
  });

  after(async () => {
    await scratch.repository.close();
    rmSync(scratch.folder, { force: true, recursive: true });
  });

  /** A default repository pub cannot reach, so a change that loses its own address fails. */
  const DEAD = 'http://127.0.0.1:9/nothing';

  const environment = (defaultUrl = scratch.repository.url): NodeJS.ProcessEnv =>
    hardened(scratch.folder, defaultUrl);

  const write = (files: Readonly<Record<string, string>>): void => {
    rmSync(scratch.root, { force: true, recursive: true });

    for (const [name, text] of Object.entries(files)) {
      const location = path.join(scratch.root, name);

      mkdirSync(path.dirname(location), { recursive: true });
      writeFileSync(location, text);
    }
  };

  const onDisk = (uri: string): string => path.join(scratch.root, uri.replace(/^\/ws\/?/u, ''));

  const read = (env: NodeJS.ProcessEnv): Promise<WorkspaceRead> =>
    discoverProjects(filesFromDisk(scratch.root), {
      defaultRoute: defaultRepositoryOf(env),
      trusted: true,
    });

  /** The projects and packages as the view lists them, every package asked of its repository. */
  const listed = async (env: NodeJS.ProcessEnv) => {
    const found = await discoverProjects(filesFromDisk(scratch.root), {
      defaultRoute: defaultRepositoryOf(env),
      trusted: true,
    });
    const lookups = new Map<string, PackageLookup>();
    const repositories = new PubRepositories(http);

    await checkPackages(
      {
        isCurrent: () => true,
        listing: (route, signal) => repositories.listing(route.url, route.name, signal),
        lookups,
        onProgress: () => undefined,
        signal: new AbortController().signal,
      },
      planLookups(found, lookups),
    );

    const packages: InstalledPackage[] = buildInstalledPackages(found.projects, lookups, {
      declarations: found.declarations,
      hostedSources: found.hostedSources,
      installedSdks: () => ({ dart: '3.14.1' }),
      trusted: true,
    });

    return {
      context: { hostedSources: found.hostedSources, packages, projects: found.projects },
      found,
    };
  };

  const apply = async (
    title: string,
    plan: Plan,
    env: NodeJS.ProcessEnv,
    logged: string[] = [],
    flutterRoot?: string,
  ): Promise<RunReport> => {
    const run = await runPlan(plan, {
      directoryOf: (project) => path.dirname(onDisk(project.uri)),
      executables: {
        dart: dart ?? '',
        ...(flutterRoot ? { flutter: { executable: dart ?? '', root: flutterRoot } } : {}),
      },
      log: (text) => logged.push(text),
      readPubspec: (uri) =>
        Promise.resolve(existsSync(onDisk(uri)) ? readFileSync(onDisk(uri), 'utf8') : undefined),
      readWorkspace: () => read(env),
      run: createPubRunner({ workspaceFolders: () => [], environment: () => env }),
    });

    return reportRun(title, run.results, plan.skipped, run.notRun);
  };

  // Never synchronous: the repository is served by this same process.
  const pubGet = async (env: NodeJS.ProcessEnv, directory = scratch.root): Promise<void> => {
    await run(dart ?? 'dart', ['pub', 'get', '--no-example'], { cwd: directory, env });
  };

  const APP = '/ws/pubspec.yaml';

  it('installs, updates within and past the constraint, and uninstalls, each read back clean', async () => {
    const env = environment();
    const declared = (gamma: string): string =>
      `name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  alpha: ^1.0.0\n  gamma: ${gamma}\ndev_dependencies:\n  beta: ^1.0.0\n`;

    // gamma is locked at 1.0.0 under ^1.0.0, which allows 1.5.0: an update within the constraint.
    write({ 'pubspec.yaml': declared('1.0.0') });
    await pubGet(env);
    writeFileSync(path.join(scratch.root, 'pubspec.yaml'), declared('^1.0.0'));

    let { context } = await listed(env);
    let report = await apply(
      'Installing old',
      planInstall(context, { id: 'old', projectUris: [APP], version: '1.0.0' }),
      env,
    );

    assert.equal(report.level, 'information', report.message);
    assert.match(readFileSync(path.join(scratch.root, 'pubspec.yaml'), 'utf8'), /old: \^1\.0\.0/u);

    // Update all moves gamma within ^1.0.0, and leaves alpha and beta, whose updates are past it.
    ({ context } = await listed(env));
    report = await apply(
      'Updating all',
      planUpdate(context, { ids: ['alpha', 'beta', 'gamma'], lockOnly: true, projectUris: [APP] }),
      env,
    );
    assert.equal(report.level, 'warning', report.message);
    assert.match(report.message, /^Updating all finished\./u);
    assert.match(report.message, /Left alone: alpha in app: 2\.0\.0 is outside \^1\.0\.0/u);

    ({ context } = await listed(env));
    const gamma = context.packages.find((entry) => entry.id === 'gamma')?.installs[0];

    assert.equal(gamma?.locked, '1.5.0');
    assert.match(
      readFileSync(path.join(scratch.root, 'pubspec.yaml'), 'utf8'),
      /gamma: \^1\.0\.0/u,
    );

    report = await apply(
      'Updating alpha',
      planUpdate(context, { ids: ['alpha'], lockOnly: false, projectUris: [APP] }),
      env,
    );
    assert.equal(report.level, 'information', report.message);

    // beta's update is 2.0.0, past ^1.0.0, and it is a dev dependency: it stays one.
    ({ context } = await listed(env));
    report = await apply(
      'Updating beta',
      planUpdate(context, { ids: ['beta'], lockOnly: false, projectUris: [APP] }),
      env,
    );
    assert.equal(report.level, 'information', report.message);

    const pubspec = readFileSync(path.join(scratch.root, 'pubspec.yaml'), 'utf8');

    assert.match(pubspec, /alpha: \^2\.0\.0/u);
    assert.match(pubspec, /dev_dependencies:\n {2}beta: \^2\.0\.0/u);

    ({ context } = await listed(env));
    report = await apply(
      'Removing gamma',
      planUninstall(context, { id: 'gamma', projectUris: [APP] }),
      env,
    );
    assert.equal(report.level, 'information', report.message);
    assert.doesNotMatch(readFileSync(path.join(scratch.root, 'pubspec.yaml'), 'utf8'), /gamma/u);
    assert.doesNotMatch(readFileSync(path.join(scratch.root, 'pubspec.lock'), 'utf8'), /gamma/u);
  });

  it('keeps a hosted declaration at its own repository when the default is elsewhere', async () => {
    const env = environment(DEAD);

    write({
      'pubspec.yaml': `name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  alpha:\n    hosted: ${scratch.repository.url}\n    version: ^1.0.0\n`,
    });
    await pubGet(env);

    const { context } = await listed(env);
    const report = await apply(
      'Updating alpha',
      planUpdate(context, { ids: ['alpha'], lockOnly: false, projectUris: [APP] }),
      env,
    );

    assert.equal(report.level, 'information', report.message);
    assert.match(
      readFileSync(path.join(scratch.root, 'pubspec.yaml'), 'utf8'),
      new RegExp(
        `hosted: ${scratch.repository.url.replaceAll('.', '\\.')}\\n {4}version: \\^2\\.0\\.0`,
        'u',
      ),
    );
  });

  it('leaves both files byte for byte when pub refuses, and says so in pub’s words', async () => {
    const env = environment();

    write({
      'pubspec.yaml': 'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  alpha: ^1.0.0\n',
    });
    await pubGet(env);

    const pubspec = readFileSync(path.join(scratch.root, 'pubspec.yaml'), 'utf8');
    const lock = readFileSync(path.join(scratch.root, 'pubspec.lock'), 'utf8');
    const { context } = await listed(env);
    const report = await apply(
      'Installing alpha',
      planInstall(context, { id: 'alpha', projectUris: [APP], version: '9.0.0' }),
      env,
    );

    assert.equal(report.level, 'error');
    assert.match(report.message, /doesn't match any versions, version solving failed/u);
    assert.doesNotMatch(report.message, /changed before the error/u);
    assert.equal(readFileSync(path.join(scratch.root, 'pubspec.yaml'), 'utf8'), pubspec);
    assert.equal(readFileSync(path.join(scratch.root, 'pubspec.lock'), 'utf8'), lock);
  });

  it('never runs a git the project committed, however the PATH names the project', async function () {
    if (process.platform === 'win32') {
      // The Windows half is a step of the release-candidate check (sandbox/README.md).
      this.skip();
    }

    const ran = path.join(scratch.folder, 'planted-git-ran');
    const env = environment();

    write({
      git: `#!/bin/sh\necho "$@" >> ${JSON.stringify(ran)}\nexit 1\n`,
      'pubspec.yaml':
        'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  thing:\n    git: https://127.0.0.1:9/thing.git\n',
    });
    chmodSync(path.join(scratch.root, 'git'), 0o755);

    // A relative entry, an empty one and the project's own folder: each finds the planted git
    // first when pub is given the PATH as it is.
    const pathed = { ...env, PATH: `.::${scratch.root}:${env.PATH ?? ''}:` };
    const pub = createPubRunner({ workspaceFolders: () => [], environment: () => pathed });

    await pub({ args: ['pub', 'get', '--no-example'], command: dart ?? '' }, scratch.root);
    assert.equal(existsSync(ran), false, 'the planted git ran');
  });

  it('runs no package’s build hook on install or update', async () => {
    const env = environment();

    write({ 'pubspec.yaml': 'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies: {}\n' });
    await pubGet(env);

    let { context } = await listed(env);

    await apply(
      'Installing hooked',
      planInstall(context, { id: 'hooked', projectUris: [APP], version: '1.0.0' }),
      env,
    );
    writeFileSync(
      path.join(scratch.root, 'pubspec.yaml'),
      'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  hooked: 1.0.0\n',
    );
    await pubGet(env);
    writeFileSync(
      path.join(scratch.root, 'pubspec.yaml'),
      'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  hooked: ^1.0.0\n',
    );
    ({ context } = await listed(env));
    await apply(
      'Updating hooked',
      planUpdate(context, { ids: ['hooked'], lockOnly: true, projectUris: [APP] }),
      env,
    );

    assert.match(
      readFileSync(path.join(scratch.root, 'pubspec.lock'), 'utf8'),
      /version: "1\.1\.0"/u,
    );
    assert.equal(existsSync(scratch.marker), false, 'the hook wrote its marker');
  });

  it('reads a dependency’s SDK constraint as pub does: <3.0.0 is <4.0.0 once null-safe', async () => {
    const env = environment();
    const version = /Dart SDK version: (\S+)/u.exec(
      (await run(dart ?? 'dart', ['--version'], { encoding: 'utf8', env })).stdout,
    )?.[1];

    write({
      'pubspec.yaml': 'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  old: ^1.0.0\n',
    });
    await pubGet(env);
    assert.equal(sdkAllowsVersion('>=2.12.0 <3.0.0', version ?? ''), true);

    write({
      'pubspec.yaml': 'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  older: ^1.0.0\n',
    });
    await assert.rejects(pubGet(env));
    assert.equal(sdkAllowsVersion('>=2.10.0 <3.0.0', version ?? ''), false);
  });

  it('reads a dependency’s Flutter constraint as pub does: its upper bound is ignored', async () => {
    const flutterRoot = path.join(scratch.folder, 'flutter');
    const setFlutter = (version: string): void => {
      mkdirSync(path.join(flutterRoot, 'bin', 'cache'), { recursive: true });
      // A stand-in Flutter root: pub reads only this file of it to know the Flutter version.
      writeFileSync(
        path.join(flutterRoot, 'bin', 'cache', 'flutter.version.json'),
        JSON.stringify({ flutterVersion: version }),
      );
    };
    const env = { ...environment(), FLUTTER_ROOT: flutterRoot };

    write({
      'pubspec.yaml': 'name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  flut: ^1.0.0\n',
    });
    setFlutter('3.50.0');
    await pubGet(env);
    assert.equal(flutterAllowsVersion('>=1.0.0 <2.0.0', '3.50.0'), true);

    rmSync(path.join(scratch.root, 'pubspec.lock'));
    setFlutter('0.9.0');
    await assert.rejects(pubGet(env));
    assert.equal(flutterAllowsVersion('>=1.0.0 <2.0.0', '0.9.0'), false);
  });

  it('never repeats a secret from a repository’s address or PUB_HOSTED_URL', async () => {
    const env = environment();
    const logged: string[] = [];
    const secret = `${scratch.repository.url.replace(/\/pub\/$/u, '')}/S3CR3T-PLANTED/`;

    write({
      'pubspec.yaml': `name: app\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  alpha:\n    hosted: ${secret}\n    version: ^1.0.0\n`,
    });

    const { context } = await listed(env);
    const report = await apply(
      'Installing alpha',
      planInstall(context, { id: 'alpha', projectUris: [APP], version: '2.0.0' }),
      env,
      logged,
    );

    assert.equal(report.level, 'error');
    assert.doesNotMatch(`${report.message}\n${logged.join('\n')}`, /S3CR3T|PLANTED/u);

    const withPassword = { ...env, PUB_HOSTED_URL: 'http://user:hunter2-PLANTED@127.0.0.1:9/' };
    const refused = await createPubRunner({
      workspaceFolders: () => [],
      environment: () => withPassword,
    })({ args: ['pub', 'get', '--no-example'], command: dart ?? '' }, scratch.root);

    assert.notEqual(refused.code, 0);
    assert.doesNotMatch(refused.output, /hunter2|PLANTED/u);
  });

  it('consolidates two lone packages through the lock and through a raised constraint', async () => {
    const env = environment();

    write({
      'a/pubspec.yaml': 'name: a\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  alpha: 2.0.0\n',
      'b/pubspec.yaml': 'name: b\nenvironment:\n  sdk: ^3.6.0\ndependencies:\n  alpha: ^1.0.0\n',
    });
    await pubGet(env, path.join(scratch.root, 'a'));
    await pubGet(env, path.join(scratch.root, 'b'));

    const { context } = await listed(env);
    const alpha = context.packages.find((entry) => entry.id === 'alpha');

    assert.deepEqual(alpha?.consolidation, { kind: 'needed', version: '2.0.0' });

    const report = await apply(
      'Consolidating alpha',
      planConsolidate(context, {
        ids: ['alpha'],
        projectUris: ['/ws/a/pubspec.yaml', '/ws/b/pubspec.yaml'],
      }),
      env,
    );

    assert.equal(report.level, 'information', report.message);
    assert.match(
      readFileSync(path.join(scratch.root, 'b', 'pubspec.yaml'), 'utf8'),
      /alpha: \^2\.0\.0/u,
    );
  });

  it('changes one member of a workspace, and moves the root’s shared lock', async () => {
    const env = environment();

    write({
      'pubspec.yaml':
        'name: _\nenvironment:\n  sdk: ^3.6.0\nworkspace:\n  - pkgs/one\n  - pkgs/two\n',
      'pkgs/one/pubspec.yaml':
        'name: one\nenvironment:\n  sdk: ^3.6.0\nresolution: workspace\ndependencies:\n  gamma: 1.0.0\n',
      'pkgs/two/pubspec.yaml':
        'name: two\nenvironment:\n  sdk: ^3.6.0\nresolution: workspace\ndependencies:\n  alpha: ^1.0.0\n',
    });
    await pubGet(env);

    const two = readFileSync(path.join(scratch.root, 'pkgs', 'two', 'pubspec.yaml'), 'utf8');
    const { context } = await listed(env);
    const report = await apply(
      'Installing gamma',
      planInstall(context, {
        id: 'gamma',
        projectUris: ['/ws/pkgs/one/pubspec.yaml'],
        version: '1.5.0',
      }),
      env,
    );

    assert.equal(report.level, 'information', report.message);
    assert.match(
      readFileSync(path.join(scratch.root, 'pkgs', 'one', 'pubspec.yaml'), 'utf8'),
      /gamma: \^1\.5\.0/u,
    );
    assert.equal(readFileSync(path.join(scratch.root, 'pkgs', 'two', 'pubspec.yaml'), 'utf8'), two);
    assert.match(
      readFileSync(path.join(scratch.root, 'pubspec.lock'), 'utf8'),
      /version: "1\.5\.0"/u,
    );
    assert.equal(existsSync(path.join(scratch.root, 'pkgs', 'one', 'pubspec.lock')), false);
  });
});
