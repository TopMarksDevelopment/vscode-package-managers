import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const ROOT = path.join(__dirname, '..', '..', '..');
const WORKFLOWS = path.join(ROOT, '.github', 'workflows');

const workflows = readdirSync(WORKFLOWS)
  .filter((name) => /\.ya?ml$/u.test(name))
  .map((name) => ({ name, text: readFileSync(path.join(WORKFLOWS, name), 'utf8') }));

/** The text of each job under `jobs:`, by the id it is given at two spaces of indent. */
function jobsOf(text: string): Map<string, string> {
  const body = text.slice(text.indexOf('\njobs:\n') + '\njobs:\n'.length);
  const jobs = new Map<string, string>();
  const starts = [...body.matchAll(/^ {2}([A-Za-z0-9_-]+):\s*$/gmu)];

  starts.forEach((start, index) => {
    jobs.set(start[1] ?? '', body.slice(start.index, starts[index + 1]?.index ?? body.length));
  });

  return jobs;
}

function workflowText(workflow: string): string {
  const found = workflows.find(({ name }) => name === workflow);
  assert.ok(found, workflow);

  return found.text;
}

/** The text of one job of one workflow, or a failed assertion if either is missing. */
function job(workflow: string, id: string): string {
  const found = workflows.find(({ name }) => name === workflow);
  assert.ok(found, workflow);
  const text = jobsOf(found.text).get(id);
  assert.ok(text, `${workflow}: ${id}`);

  return text;
}

/** The `run: |` script of the step a job names, as bash would be given it. */
function runOf(jobText: string, step: string): string {
  const start = jobText.indexOf(`- name: ${step}\n`);
  assert.ok(start >= 0, step);
  const lines = jobText.slice(start).split('\n');
  const run = lines.findIndex((line) => /^ {8}run: \|$/u.test(line));
  assert.ok(run > 0, step);
  const body: string[] = [];

  for (const line of lines.slice(run + 1)) {
    if (line.trim() !== '' && !line.startsWith(' '.repeat(10))) {
      break;
    }
    body.push(line.slice(10));
  }

  return body.join('\n');
}

/** The `env:` of the step a job names, as it is written. */
function runEnv(jobText: string, step: string): string {
  const start = jobText.indexOf(`- name: ${step}\n`);
  assert.ok(start >= 0, step);
  const rest = jobText.slice(start + 1);
  const end = rest.search(/\n {6}(?:- |#)/u);
  const text = end < 0 ? rest : rest.slice(0, end);
  const env = /\n {8}env:\n((?: {10}.*\n?)+)/u.exec(`${text}\n`)?.[1];
  assert.ok(env, step);

  return env
    .split('\n')
    .map((line) => line.slice(10))
    .join('\n')
    .trim();
}

/** The line, outside comments, where a command first appears, so steps can be put in order; -1 if none. */
function stepAt(text: string, command: RegExp): number {
  return text.split('\n').findIndex((line) => !/^\s*#/u.test(line) && command.test(line));
}

describe('the GitHub workflows', () => {
  it('use an action only by the commit it is, so a moved tag cannot change what runs', () => {
    for (const { name, text } of workflows) {
      const uses = [...text.matchAll(/^\s*(?:-\s+)?uses:\s*(\S+)(.*)$/gmu)];

      assert.ok(uses.length > 0, name);

      for (const [, action, rest] of uses) {
        assert.match(action ?? '', /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/u, `${name}: ${action ?? ''}`);
        // The version, so a person and Dependabot can see what the commit is: the tag as the action
        // names it, with a `v` or without (setup-php's tags have none).
        assert.match(rest ?? '', /^\s+#\s*v?\d+(?:\.\d+)*\s*$/u, `${name}: ${action ?? ''}`);
      }
    }
  });

  it('give the token only what each job needs, and none of them write access by default', () => {
    for (const { name, text } of workflows) {
      assert.match(text, /^permissions:\s*(?:\{\}|\n {2}contents: read)\s*$/mu, name);
      assert.doesNotMatch(text, /pull_request_target/u, name);
    }
  });

  it('give every job a time limit, so a hung job cannot run for six hours', () => {
    for (const { name, text } of workflows) {
      const jobs = jobsOf(text);

      assert.ok(jobs.size > 0, name);

      for (const [id, job] of jobs) {
        assert.match(job, /^ {4}timeout-minutes: \d+\s*$/mu, `${name}: ${id}`);
      }
    }
  });

  it('install dependencies without running the install scripts of any of them', () => {
    for (const { name, text } of workflows) {
      for (const [, command] of text.matchAll(/run:\s*(npm (?:ci|install)\b.*)$/gmu)) {
        assert.match(command ?? '', /--ignore-scripts/u, `${name}: ${command ?? ''}`);
      }
    }
  });

  it('let one job ask for an OIDC token, behind the environment, that builds and tests nothing', () => {
    // Trusted Publishing: no credential for either registry is stored, in any workflow. ovsx's
    // variables are named only by the step that refuses to run when one is set: none is set, as a
    // token, an ID token, a registry or an audience would steer it away from trusted publishing.
    for (const { name, text } of workflows) {
      assert.doesNotMatch(text, /VSCE_PAT|secrets\.|--pat\b|--azure-credential/u, name);
      assert.doesNotMatch(
        text,
        /^\s*OVSX_\w+\s*:|OVSX_\w+=|OIDC_AUDIENCE\s*[:=]|ovsx .*\s(?:-p|--pat|--idToken)\b/mu,
        name,
      );
      // Not for the whole workflow: only a job may be given it.
      assert.doesNotMatch(text.slice(0, text.indexOf('\njobs:\n')), /id-token/u, name);
    }

    const holders = workflows.flatMap(({ name, text }) =>
      [...jobsOf(text)]
        .filter(([, job]) => /id-token/u.test(job))
        .map(([id, job]) => ({ name, id, job })),
    );

    assert.deepEqual(
      holders.map(({ name, id }) => `${name}: ${id}`),
      ['publish.yml: publish'],
    );

    const { id, job } = holders[0] ?? { id: '', job: '' };

    assert.match(job, /^ {4}permissions:\n {6}contents: read\n {6}id-token: write\n {4}\S/mu, id);
    assert.match(job, /^ {4}environment: marketplace\s*$/mu, id);
    assert.doesNotMatch(job, /npm (?:run|test)\b|xvfb|setup-dotnet/u, id);
    assert.doesNotMatch(job, /contents:\s*write/u, id);
    assert.match(job, /persist-credentials:\s*false/u, id);
    assert.match(job, /needs:/u, id);
  });

  it('restore no cache in Publish or a job that can ask for a token, so no other job can plant what it runs', () => {
    // Every job of `publish.yml`, not only the one that asks for a token: what the build job packages
    // is published unrebuilt, and CI on `main` saves the same cache key.
    const holders = workflows.flatMap(({ name, text }) =>
      [...jobsOf(text)].filter(
        ([, job]) => name === 'publish.yml' || /id-token: write|secrets\./u.test(job),
      ),
    );

    assert.ok(holders.length >= 3);

    for (const [id, job] of holders) {
      // A cache entry another job saved is a tar archive unpacked on this runner before a token is
      // asked for, so it could replace the Node.js that runs `vsce publish`.
      assert.doesNotMatch(job, /actions\/cache\b|^\s+cache:/mu, id);
      // setup-node turns its cache on by itself when `package.json` names a package manager.
      for (const [step] of job.matchAll(/uses: actions\/setup-node@[\s\S]*?(?=\n {6}- |$)/gu)) {
        assert.match(step, /^\s+package-manager-cache: false\s*$/mu, id);
      }
    }
  });

  it('give write access to a job with no secret, and only to attach what was built', () => {
    const publish = workflows.find(({ name }) => name === 'publish.yml');
    assert.ok(publish);

    for (const [id, job] of jobsOf(publish.text)) {
      if (/contents:\s*write/u.test(job)) {
        assert.doesNotMatch(job, /secrets\.|environment:|id-token/u, id);
        assert.doesNotMatch(job, /npm (?:ci|run|test)\b|npx|node |actions\/checkout/u, id);
      }
    }

    assert.match(publish.text, /contents:\s*write/u);
  });

  it('scan every commit a push or pull request adds for secrets, with gitleaks checked by its hash', () => {
    const linux = job('ci.yml', 'linux');
    const scan = stepAt(linux, /gitleaks git\b/u);

    assert.ok(stepAt(linux, /scripts\/install-gitleaks\.sh/u) >= 0);
    assert.ok(scan > stepAt(linux, /scripts\/install-gitleaks\.sh/u));
    // The range of the change, so a secret added and removed in one push is still in it.
    assert.match(linux, /--log-opts="\$BASE\.\.HEAD"/u);
    assert.match(linux, /fetch-depth: 0/u);

    const installer = readFileSync(path.join(ROOT, 'scripts', 'install-gitleaks.sh'), 'utf8');

    assert.match(installer, /^VERSION=\d+\.\d+\.\d+$/mu);
    assert.match(installer, /^SHA256=[0-9a-f]{64}$/mu);
    assert.match(installer, /sha256sum --check/u);
  });

  it('run the Dart manager\u2019s real-Dart tests in the Linux job, with Dart checked by its hash', () => {
    const linux = job('ci.yml', 'linux');
    const install = stepAt(linux, /scripts\/install-dart\.sh/u);

    // A step of the Linux job, not a job of its own, before the tests that need it.
    assert.ok(install >= 0);
    assert.ok(stepAt(linux, /npm run check\b/u) > install);
    // A skip is a failure there: the step that runs the unit tests says Dart is expected.
    assert.match(linux, /env:\n\s+REQUIRE_DART: '1'\n\s+run: npm run check\s*$/mu);

    for (const [id, other] of jobsOf(workflowText('ci.yml'))) {
      if (id !== 'linux') {
        assert.doesNotMatch(other, /install-dart|REQUIRE_DART/u, id);
      }
    }

    const installer = readFileSync(path.join(ROOT, 'scripts', 'install-dart.sh'), 'utf8');

    assert.match(installer, /^VERSION=\d+\.\d+\.\d+$/mu);
    assert.match(installer, /^SHA256=[0-9a-f]{64}$/mu);
    assert.match(installer, /sha256sum --check --strict/u);
    assert.match(installer, /https:\/\/storage\.googleapis\.com\/dart-archive\//u);
    // Checked before it is unpacked or put on the PATH.
    assert.ok(installer.indexOf('sha256sum --check') < installer.indexOf('unzip'));
    assert.ok(installer.indexOf('unzip') < installer.indexOf('GITHUB_PATH'));
  });

  it('install uv and Poetry, and all Poetry needs, by hash and from wheels alone', () => {
    const linux = job('ci.yml', 'linux');
    const install = stepAt(linux, /scripts\/install-python-tools\.sh/u);

    assert.ok(install >= 0);
    assert.ok(stepAt(linux, /npm run check\b/u) > install);

    for (const { name, text } of workflows) {
      // pipx and a bare pip install take whatever the index serves for a version.
      assert.doesNotMatch(text, /pipx install|pip install/u, name);
    }

    const installer = readFileSync(path.join(ROOT, 'scripts', 'install-python-tools.sh'), 'utf8');

    assert.match(installer, /--require-hashes --only-binary :all: --requirement /u);
    assert.doesNotMatch(installer, /--no-deps|--trusted-host|--index-url|--extra-index-url/u);

    for (const [tool, version] of [
      ['uv', '0.11.32'],
      ['poetry', '2.4.3'],
    ] as const) {
      const requirements = readFileSync(
        path.join(ROOT, 'scripts', 'python-tools', `${tool}.txt`),
        'utf8',
      );
      // Each requirement: an exact version, then at least one SHA-256 of a file of it.
      const entries = requirements
        .split('\n')
        .filter((line) => line !== '' && !line.trimStart().startsWith('#'))
        .join('\n')
        .split(/\n(?=\S)/u);

      assert.ok(entries.length > 0, tool);
      assert.match(requirements, new RegExp(`^${tool}==${version.replace(/\./gu, '\\.')} `, 'mu'));
      for (const entry of entries) {
        assert.match(
          entry,
          /^[a-z0-9-]+==[\w.]+(?: ;[^\\\n]*)? \\\n(?: {4}--hash=sha256:[0-9a-f]{64}(?: \\)?\n?)+$/u,
          `${tool}: ${entry.split('\n')[0] ?? ''}`,
        );
      }
      assert.doesNotMatch(requirements, /^-[^-]|^--(?!hash)|^ +-(?!-hash)/mu, tool);
    }
  });

  it('end CI with one check that needs every other job and is never skipped', () => {
    const jobs = jobsOf(workflowText('ci.yml'));
    const all = job('ci.yml', 'all-checks');

    // The name is what the ruleset requires; renaming it unprotects `main` until the ruleset follows.
    assert.match(all, /^ {4}name: All checks passed$/mu);
    // Every other job, so one added later is required as soon as it is listed.
    assert.deepEqual(
      /^ {4}needs: \[([^\]]*)\]$/mu
        .exec(all)?.[1]
        ?.split(',')
        .map((id) => id.trim()),
      [...jobs.keys()].filter((id) => id !== 'all-checks'),
    );
    // A ruleset counts a skipped check as passed, so it runs whatever the jobs before it did.
    assert.match(all, /^ {4}if: always\(\)$/mu);
    // A job that may fail without failing the run would pass this check while broken.
    for (const [id, other] of jobs) {
      assert.doesNotMatch(other, /continue-on-error/u, id);
    }
  });

  it('pass the aggregate check only when every job passed or was skipped by its own condition', function () {
    if (process.platform === 'win32') {
      // The step runs on Linux; Windows has no bash to run it with here.
      this.skip();
    }

    const all = job('ci.yml', 'all-checks');
    const script = runOf(all, 'Check the result of every job');

    assert.equal(
      runEnv(all, 'Check the result of every job'),
      [
        'LINUX: ${{ needs.linux.result }}',
        'CODE: ${{ needs.linux.outputs.code }}',
        'WINDOWS: ${{ needs.windows.result }}',
        'MACOS: ${{ needs.macos.result }}',
      ].join('\n'),
    );

    const results = ['success', 'failure', 'cancelled', 'skipped', ''];
    const cases = results.flatMap((linux) =>
      ['true', 'false', ''].flatMap((code) =>
        results.flatMap((windows) => results.map((macos) => ({ linux, code, windows, macos }))),
      ),
    );
    // Every case in one bash, each in a subshell of its own, as one process each is slow.
    const quote = (value: string) => `'${value}'`;
    const outcomes = spawnSync(
      'bash',
      [
        '-c',
        [
          `step() {\n${script}\n}`,
          ...cases.map(
            ({ linux, code, windows, macos }) =>
              `if (LINUX=${quote(linux)} CODE=${quote(code)} WINDOWS=${quote(windows)} ` +
              `MACOS=${quote(macos)}; set -e; step) >/dev/null 2>&1; then echo pass; else echo fail; fi`,
          ),
        ].join('\n'),
      ],
      { encoding: 'utf8' },
    )
      .stdout.trim()
      .split('\n');
    const passes = (linux: string, code: string, windows: string, macos: string) =>
      outcomes[
        cases.findIndex(
          (one) =>
            one.linux === linux &&
            one.code === code &&
            one.windows === windows &&
            one.macos === macos,
        )
      ] === 'pass';

    assert.equal(outcomes.length, cases.length);
    // A pull request that changes code; a push to `main` or a dispatch that ran macOS too.
    assert.ok(passes('success', 'true', 'success', 'skipped'));
    assert.ok(passes('success', 'true', 'success', 'success'));
    // A change to documentation alone, where Windows and macOS have nothing to test.
    assert.ok(passes('success', 'false', 'skipped', 'skipped'));

    for (const { linux, code, windows, macos } of cases) {
      const expected =
        linux === 'success' &&
        (windows === 'success' || (windows === 'skipped' && code === 'false')) &&
        (macos === 'success' || macos === 'skipped');

      assert.equal(
        passes(linux, code, windows, macos),
        expected,
        `linux=${linux} code=${code} windows=${windows} macos=${macos}`,
      );
    }
  });

  it('run one publishing run at a time, and keep a dry run from cancelling one that waits', () => {
    const text = workflowText('publish.yml');
    const head = text.slice(0, text.indexOf('\njobs:\n'));

    // A run that publishes (the publish job's own condition) shares the group; a dry run has a
    // group of its own, as a newer waiting run in a group cancels the one waiting before it.
    assert.match(
      head,
      /^concurrency:\n {2}group: \$\{\{ inputs\.publish && 'publish' \|\| format\('publish-test-\{0\}', github\.run_id\) \}\}\n {2}cancel-in-progress: false$/mu,
    );
  });

  it('pin ovsx, with its hash, at a version that has trusted publishing', () => {
    const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')) as {
      packages: Record<string, { version?: string; resolved?: string; integrity?: string }>;
    };
    const ovsx = lock.packages['node_modules/ovsx'];

    assert.ok(ovsx);
    // `--trusted-publishing` and the per-extension token it asks for are in 1.4.0.
    const [major = 0, minor = 0] = (ovsx.version ?? '').split('.').map(Number);
    assert.ok(major > 1 || (major === 1 && minor >= 4), ovsx.version);
    assert.match(ovsx.resolved ?? '', /^https:\/\/registry\.npmjs\.org\/ovsx\/-\/ovsx-/u);
    assert.match(ovsx.integrity ?? '', /^sha512-[A-Za-z0-9+/]+=*$/u);
  });

  it('scan the tree Publish packages for secrets before it is packaged', () => {
    const build = job('publish.yml', 'build');
    const scan = stepAt(build, /gitleaks dir\b/u);

    assert.ok(scan > stepAt(build, /scripts\/install-gitleaks\.sh/u));
    assert.ok(stepAt(build, /npm run package/u) > scan);
  });

  it('report every finding, redacted, with no gitleaks rule turned off', () => {
    for (const { name, text } of workflows) {
      for (const [command] of text.matchAll(/gitleaks (?:git|dir)\b.*$/gmu)) {
        assert.match(command, /--config \.gitleaks\.toml/u, name);
        assert.match(command, /--redact\b/u, name);
        assert.match(command, /--exit-code 1\b/u, name);
        assert.doesNotMatch(command, /--baseline|--ignore-gitleaks-allow|--max-target/u, name);
      }
    }

    const config = readFileSync(path.join(ROOT, '.gitleaks.toml'), 'utf8');

    assert.match(config, /^useDefault = true$/mu);
    // gitleaks ignores `condition` on an entry that names no rule and allows its whole path, so an
    // entry scoped to paths must name the rules it applies to.
    for (const entry of config.split(/^\[\[allowlists\]\]$/mu).slice(1)) {
      if (/^paths\s*=/mu.test(entry)) {
        assert.match(entry, /^targetRules\s*=\s*\[\s*"[\w-]+"/mu, entry);
      }
    }
    assert.doesNotMatch(config, /disabledRules|^\s*\[\[rules\]\]/mu);
    // Findings are allowed only by the committed config, not by a file of fingerprints.
    assert.ok(!existsSync(path.join(ROOT, '.gitleaksignore')));
  });

  it('publish what the build decided, decided before anything is built', () => {
    const build = job('publish.yml', 'build');
    const plan = stepAt(build, /scripts\/release-plan\.mjs/u);

    assert.ok(plan >= 0);
    assert.ok(stepAt(build, /npm ci\b/u) > plan);
    // The flag the release job publishes the release with is the one the plan checks.
    assert.match(
      build,
      /^ {10}RELEASE_PRERELEASE: \$\{\{ inputs\.publish && format\('\{0\}', inputs\.prerelease\) \|\| '' \}\}$/mu,
    );
    // A test run may have nothing new; a run that publishes may not. The flag is the publish job's
    // own condition.
    assert.match(
      build,
      /PUBLISH: \$\{\{ github\.event_name == 'workflow_dispatch' && inputs\.publish \}\}/u,
    );
    assert.match(
      job('publish.yml', 'publish'),
      /^ {4}if: github\.event_name == 'workflow_dispatch' && inputs\.publish$/mu,
    );
    assert.match(build, /publish: \$\{\{ steps\.plan\.outputs\.publish \}\}/u);
  });

  it('package each extension on its own version\u2019s channel, which `vsce publish --pre-release` needs', () => {
    const packager = readFileSync(path.join(ROOT, 'scripts', 'package.mjs'), 'utf8');

    // vsce 4.1.0 refuses `--pre-release` with `--packagePath` for a file packaged without it.
    assert.match(packager, /^\s+preRelease: isPreRelease\(manifest\.name, manifest\.version\),$/mu);
  });

  it('publish exactly the files and channels of the plan, and decide nothing in the token job', () => {
    const publish = job('publish.yml', 'publish');

    // A release marked as a pre-release is published, as one, rather than skipped.
    assert.doesNotMatch(publish, /prerelease/u);
    // Each registry publishes its own plan, and the check sees all three.
    assert.match(
      runEnv(publish, 'Publish to Visual Studio Marketplace'),
      /^PLAN: \$\{\{ needs\.build\.outputs\.marketplace \}\}$/mu,
    );
    assert.match(
      runEnv(publish, 'Publish to Open VSX'),
      /^PLAN: \$\{\{ needs\.build\.outputs\.openvsx \}\}$/mu,
    );
    for (const output of ['marketplace', 'openvsx', 'publish']) {
      assert.match(
        job('publish.yml', 'build'),
        new RegExp(`^ {6}${output}: \\$\\{\\{ steps\\.plan\\.outputs\\.${output} \\}\\}$`, 'mu'),
      );
    }
    // Nothing that could choose files or channels: no script but the check, which reads the plan
    // and the files and decides nothing; no glob of `dist/`; no Marketplace.
    assert.deepEqual(
      [...publish.matchAll(/\bnode .*$|scripts\/.*$/gmu)].map(([line]) => line),
      ['node scripts/check-vsix.mjs'],
    );
    assert.doesNotMatch(publish, /dist\/\*|dist\/top-marks|vsce show|marketplace\.visualstudio/u);
    // Every file is checked against the commit and the plan before the first is published.
    assert.ok(
      stepAt(publish, /node scripts\/check-vsix\.mjs/u) > stepAt(publish, /download-artifact/u),
    );
    assert.ok(stepAt(publish, /vsce publish/u) > stepAt(publish, /node scripts\/check-vsix\.mjs/u));
    assert.match(
      publish,
      /run: node scripts\/check-vsix\.mjs\n {8}env:\n {10}PLAN: \$\{\{ needs\.build\.outputs\.publish \}\}\n {10}MARKETPLACE_PLAN: \$\{\{ needs\.build\.outputs\.marketplace \}\}\n {10}OPEN_VSX_PLAN: \$\{\{ needs\.build\.outputs\.openvsx \}\}\n/u,
    );

    // One `vsce publish`, of one planned file at a time, with the plan's channel, by Trusted
    // Publishing: vsce asks for a new OIDC token for each, as each can be exchanged once.
    const publishes = [...publish.matchAll(/vsce publish\b.*$/gmu)];

    assert.equal(publishes.length, 1);
    assert.match(
      publishes[0]?.[0] ?? '',
      /^vsce publish --oidc "\$\{channel\[@\]\}" "\$\{again\[@\]\}" --packagePath "dist\/\$file"$/u,
    );

    for (const { name, text } of workflows) {
      for (const [command] of text.matchAll(/vsce publish\b.*$/gmu)) {
        assert.match(command, /^vsce publish --oidc\b/u, name);
      }
    }
    assert.match(publish, /read -ra entries <<< "\$PLAN"/u);
    assert.match(publish, /pre-release:\*\) channel=\(--pre-release\) ;;/u);
    assert.match(publish, /release:\*\) channel=\(\) ;;/u);
    assert.match(publish, /\*\) .*exit 1/u);
    // A file that is not a VSIX the build makes stops the job.
    assert.match(publish, /\[\[ "\$file" =~ \$VSIX_FILE \]\]/u);

    // One `ovsx publish`, of one planned file at a time, after the Marketplace, by trusted
    // publishing alone. No channel flag: ovsx ignores it for a file it did not package, and Open VSX
    // reads the channel from the file, which the check confirmed.
    const openVsx = [...publish.matchAll(/ovsx publish\b.*$/gmu)];

    assert.equal(openVsx.length, 1);
    assert.match(
      openVsx[0]?.[0] ?? '',
      // The registry and the audience are given, so neither the environment nor the registry's
      // `/api/version` can choose them: the Marketplace trusts tokens from this same job.
      /^ovsx publish --registryUrl https:\/\/open-vsx\.org --oidcAudience https:\/\/open-vsx\.org --trusted-publishing "\$\{again\[@\]\}" --packagePath "dist\/\$\{entry#\*:\}"$/u,
    );
    assert.ok(stepAt(publish, /ovsx publish/u) > stepAt(publish, /vsce publish/u));
    for (const { name, text } of workflows) {
      // Every command that runs ovsx, not a comment about it.
      for (const [command] of text.matchAll(/^(?! *#).*\bovsx\b.*$/gmu)) {
        assert.match(
          command,
          /^ +npx --no-install ovsx publish --registryUrl https:\/\/open-vsx\.org --oidcAudience https:\/\/open-vsx\.org --trusted-publishing /u,
          name,
        );
      }
    }
    // The pinned ovsx, as vsce is: `npx --no-install` runs only what `npm ci` installed.
    for (const [command] of publish.matchAll(/npx .*$/gmu)) {
      assert.match(command, /^npx --no-install (?:vsce|ovsx) publish /u, command);
    }
    const ovsxStep = runOf(publish, 'Publish to Open VSX');
    // Every `OVSX_` variable, not a list that a new one would slip past.
    assert.match(ovsxStep, /^if set="\$\(compgen -v OVSX_\)"; then$/mu);
    assert.ok(ovsxStep.indexOf('compgen -v OVSX_') < ovsxStep.indexOf('ovsx publish'));
    // A plan an earlier attempt made (only failed jobs run again) may be partly published, so each
    // registry skips what it already has; a plan this attempt made is published as it is.
    assert.match(job('publish.yml', 'build'), /^ {6}attempt: \$\{\{ github\.run_attempt \}\}$/mu);
    for (const step of ['Publish to Visual Studio Marketplace', 'Publish to Open VSX']) {
      assert.match(
        runOf(publish, step),
        /^if \[ "\$PLANNED" -lt "\$ATTEMPT" \]; then again=\(--skip-duplicate\); fi$/mu,
      );
      assert.match(runEnv(publish, step), /^ATTEMPT: \$\{\{ github\.run_attempt \}\}$/mu);
      assert.match(
        runEnv(publish, step),
        /^PLANNED: \$\{\{ needs\.build\.outputs\.attempt \}\}$/mu,
      );
    }

    // The release lists what was published, not everything that was built, and checks each entry
    // itself rather than relying on the publish job having run first.
    const attach = job('publish.yml', 'release');

    assert.match(attach, /PLAN: \$\{\{ needs\.build\.outputs\.publish \}\}/u);
    assert.match(attach, /for file in release\/\*\.vsix; do/u);
    assert.ok(stepAt(attach, /=~ \$VSIX_FILE/u) < stepAt(attach, /mv "dist\//u));
    assert.ok(stepAt(attach, /=~ \$VSIX_FILE/u) > 0);
  });

  it('publish a release only from a dispatch on its tag, after both registries, from a draft', () => {
    const text = workflowText('publish.yml');
    const on = text.slice(text.indexOf('\non:\n'), text.indexOf('\npermissions:'));

    // Release immutability locks a published release's files, so nothing may start on `published`
    // and attach to it afterwards: a dispatch is the only trigger.
    assert.match(on, /^on:\n {2}workflow_dispatch:\n {4}inputs:\n/mu);
    assert.doesNotMatch(on, /^ {2}(?!workflow_dispatch)\w+:/mu);
    for (const input of ['publish', 'prerelease']) {
      assert.match(
        on,
        new RegExp(`^ {6}${input}:\\n(?: {8}.*\\n)* {8}type: boolean\\n {8}default: false$`, 'mu'),
      );
    }

    // A run that publishes stops before anything is built unless it runs on a tag.
    const build = job('publish.yml', 'build');
    const onTag = stepAt(build, /REF_TYPE" != tag/u);

    assert.ok(onTag >= 0);
    assert.ok(onTag < stepAt(build, /gitleaks dir\b/u));
    assert.ok(onTag < stepAt(build, /scripts\/release-plan\.mjs/u));
    assert.match(build, /- name: Check a publishing run is on a tag\n {8}if: inputs\.publish\n/u);

    // Both the build and the release job hold the run to a tag of the release shape, so that a ref
    // with quotes or slashes in it never reaches an API path or the release.
    const shape = /^ {2}RELEASE_TAG: '([^']+)'$/mu.exec(text)?.[1];

    assert.equal(shape, '^v(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)(-[0-9A-Za-z.-]+)?$');
    for (const tag of ['v0.2.0', 'v1.10.3', 'v1.2.3-rc.1']) {
      assert.match(tag, new RegExp(shape ?? '', 'u'), tag);
    }
    for (const tag of [
      '0.2.0',
      'v01.2.3',
      'v1.2',
      'v1.2.3/x',
      'v"or(.draft)or"',
      'v1.2.3 ',
      'main',
    ]) {
      assert.doesNotMatch(tag, new RegExp(shape ?? '', 'u'), tag);
    }
    for (const script of [
      runOf(build, 'Check a publishing run is on a tag'),
      runOf(job('publish.yml', 'release'), 'Attach the files to the draft release and publish it'),
    ]) {
      assert.match(
        script,
        /^if \[ "\$REF_TYPE" != tag \] \|\| ! \[\[ "\$TAG" =~ \$RELEASE_TAG \]\]; then$/mu,
      );
    }
    // Every jq filter is a fixed, single-quoted program: values reach it as data (`env.TAG`).
    assert.doesNotMatch(text, /--jq (?!')/u);
    for (const [, filter] of text.matchAll(/--jq '([^']*)'/gu)) {
      assert.doesNotMatch(filter ?? '', /\$/u, filter);
    }

    // The release is published only after both registries have everything; a skipped or failed
    // publish job leaves it a draft.
    const release = job('publish.yml', 'release');

    assert.match(release, /^ {4}needs:\n {6}- build\n {6}- publish\n/mu);
    assert.match(release, /needs\.publish\.result == 'success'/u);
    assert.doesNotMatch(release, /'skipped'/u);
    assert.match(
      runEnv(release, 'Attach the files to the draft release and publish it'),
      /^PRERELEASE: \$\{\{ format\('\{0\}', inputs\.prerelease\) \}\}$/mu,
    );
    // One command publishes the release, the last, after every file is attached.
    const script = runOf(release, 'Attach the files to the draft release and publish it');
    const publishes = [...script.matchAll(/draft=false/gu)];

    assert.equal(publishes.length, 1);
    // The last command, with its continued lines joined.
    assert.match(
      script
        .replace(/\\\n\s*/gu, ' ')
        .trimEnd()
        .split('\n')
        .at(-1) ?? '',
      /^gh api -X PATCH .* -F draft=false /u,
    );
    // No other job writes to a release.
    for (const [id, other] of jobsOf(text)) {
      if (id !== 'release') {
        const commands = other
          .split('\n')
          .filter((line) => !/^\s*#/u.test(line))
          .join('\n');

        assert.doesNotMatch(commands, /gh api|releases\/|action-gh-release/u, id);
      }
    }
  });

  it('attach the files to the tag’s only draft, from the built commit, and then publish it', function () {
    // The step runs on Linux; Windows has no bash to run it with here. The stand-in `gh` runs each
    // filter through the real jq, as gh would, so a filter that a value could break is tested too.
    if (process.platform === 'win32' || spawnSync('jq', ['--version']).status !== 0) {
      this.skip();
    }

    const text = workflowText('publish.yml');
    const shape = /^ {2}RELEASE_TAG: '([^']+)'$/mu.exec(text)?.[1];
    assert.ok(shape);
    const script = runOf(
      job('publish.yml', 'release'),
      'Attach the files to the draft release and publish it',
    );
    const folder = mkdtempSync(path.join(os.tmpdir(), 'release-step-'));

    try {
      const log = path.join(folder, 'gh.txt');
      const bin = path.join(folder, 'bin');
      const work = path.join(folder, 'work');
      const container = 'top-marks-package-managers-0.1.0.vsix';
      const nuget = 'top-marks-nuget-package-manager-0.2.0.vsix';
      const sha = 'a'.repeat(40);
      const repo = 'repos/TopMarksDevelopment/vscode-package-managers';

      spawnSync('mkdir', ['-p', bin, path.join(work, 'release')]);
      writeFileSync(path.join(work, 'release', container), '');
      writeFileSync(path.join(work, 'release', nuget), '');
      // A stand-in `gh` that writes down each call, answers with the JSON of the variables below and
      // applies `--jq` with jq. An empty answer is a request that fails, as a missing tag does.
      writeFileSync(
        path.join(bin, 'gh'),
        [
          '#!/bin/bash',
          `printf '%s\\n' "$*" >> '${log}'`,
          'args=("$@"); filter=',
          'for ((i = 0; i < ${#args[@]}; i++)); do',
          '  if [ "${args[i]}" = --jq ]; then filter="${args[i+1]}"; fi',
          'done',
          'case "$*" in',
          '  *git/ref/tags/*) json="$TEST_REF" ;;',
          '  *git/tags/*) json="$TEST_TAG" ;;',
          '  *"releases?per_page=100"*) json="$TEST_RELEASES" ;;',
          '  *"-f tag_name="*) json=\'{"id": 99}\' ;;',
          '  *"/assets?per_page=100"*) json="$TEST_ASSETS" ;;',
          '  *uploads.github.com*)',
          '    if [ -n "$TEST_FAIL" ] && [[ "$*" == *"name=$TEST_FAIL "* ]]; then exit 1; fi',
          '    json=\'{"name": "uploaded"}\' ;;',
          '  *"-X DELETE"*) exit 0 ;;',
          '  *"-X PATCH"*) json=\'{"html_url": "https://example.invalid/release"}\' ;;',
          '  *) json= ;;',
          'esac',
          'if [ -z "$json" ]; then exit 1; fi',
          'if [ -n "$filter" ]; then jq -r "$filter" <<< "$json"; else echo "$json"; fi',
        ].join('\n'),
        { mode: 0o755 },
      );

      const release = (id: number, tag: string, draft: boolean) => ({ id, tag_name: tag, draft });
      const run = (extra: Record<string, string> = {}) => {
        rmSync(log, { force: true });
        const result = spawnSync('bash', ['-e', '-c', script], {
          cwd: work,
          env: {
            PATH: `${bin}${path.delimiter}${process.env.PATH ?? ''}`,
            // So that `release/*.vsix` lists the files in one order, whatever the machine.
            LC_ALL: 'C',
            RELEASE_TAG: shape,
            REPOSITORY: 'TopMarksDevelopment/vscode-package-managers',
            REF_TYPE: 'tag',
            TAG: 'v0.2.0',
            SHA: sha,
            PRERELEASE: 'false',
            TEST_REF: JSON.stringify({ object: { type: 'commit', sha } }),
            TEST_RELEASES: JSON.stringify([release(40, 'v0.1.0', false)]),
            TEST_ASSETS: '[]',
            ...extra,
          },
          encoding: 'utf8',
        });

        return {
          status: result.status,
          calls: existsSync(log)
            ? readFileSync(log, 'utf8')
                .trim()
                .split('\n')
                .map((call) => call.replace(/ --jq .*$/u, ''))
            : [],
        };
      };
      const draft = JSON.stringify([release(40, 'v0.1.0', false), release(42, 'v0.2.0', true)]);
      const lookUp = [
        `api ${repo}/git/ref/tags/v0.2.0`,
        `api --paginate ${repo}/releases?per_page=100`,
      ];
      const attach = (id: string) => [
        `api --paginate ${repo}/releases/${id}/assets?per_page=100`,
        ...[nuget, container].map(
          (file) =>
            `api https://uploads.github.com/${repo}/releases/${id}/assets?name=${file} -H Content-Type: application/octet-stream --input release/${file}`,
        ),
      ];
      const published = (id: string, prerelease: string) =>
        `api -X PATCH ${repo}/releases/${id} -F draft=false -F prerelease=${prerelease}`;

      // The owner's draft is used, and published with the run's flag once every file is on it.
      assert.deepEqual(run({ TEST_RELEASES: draft, PRERELEASE: 'true' }), {
        status: 0,
        calls: [...lookUp, ...attach('42'), published('42', 'true')],
      });
      // With no draft of the tag, one is made for it; a release of another tag is no draft of it.
      assert.deepEqual(run(), {
        status: 0,
        calls: [
          ...lookUp,
          `api ${repo}/releases -f tag_name=v0.2.0 -f name=v0.2.0 -F draft=true -F generate_release_notes=true`,
          ...attach('99'),
          published('99', 'false'),
        ],
      });
      // A file an earlier attempt attached is replaced, before anything is uploaded.
      const replaced = run({
        TEST_RELEASES: draft,
        TEST_ASSETS: JSON.stringify([{ id: 7, name: nuget }]),
      });

      assert.equal(replaced.status, 0);
      assert.deepEqual(replaced.calls.slice(2, 4), [
        `api --paginate ${repo}/releases/42/assets?per_page=100`,
        `api -X DELETE ${repo}/releases/assets/7`,
      ]);
      // An annotated tag is followed to its commit.
      assert.equal(
        run({
          TEST_REF: JSON.stringify({ object: { type: 'tag', sha: 'b'.repeat(40) } }),
          TEST_TAG: JSON.stringify({ object: { type: 'commit', sha } }),
          TEST_RELEASES: draft,
        }).status,
        0,
      );

      // Each of these stops the step before anything is attached or published: the calls it made
      // are all lookups.
      const refusals: [string, Record<string, string>][] = [
        [
          'the tag names another commit',
          { TEST_REF: JSON.stringify({ object: { type: 'commit', sha: 'c'.repeat(40) } }) },
        ],
        [
          'the annotated tag names another commit',
          {
            TEST_REF: JSON.stringify({ object: { type: 'tag', sha: 'b'.repeat(40) } }),
            TEST_TAG: JSON.stringify({ object: { type: 'commit', sha: 'c'.repeat(40) } }),
          },
        ],
        ['the tag is gone', { TEST_REF: '' }],
        [
          'the release is published',
          { TEST_RELEASES: JSON.stringify([release(41, 'v0.2.0', false)]) },
        ],
        [
          'a release is published beside the draft',
          {
            TEST_RELEASES: JSON.stringify([
              release(41, 'v0.2.0', false),
              release(42, 'v0.2.0', true),
            ]),
          },
        ],
        [
          'two drafts',
          {
            TEST_RELEASES: JSON.stringify([
              release(41, 'v0.2.0', true),
              release(42, 'v0.2.0', true),
            ]),
          },
        ],
        [
          'a file on the draft the run does not publish',
          {
            TEST_RELEASES: draft,
            TEST_ASSETS: JSON.stringify([
              { id: 7, name: 'notes.pdf' },
              { id: 8, name: nuget },
            ]),
          },
        ],
        ['an empty flag', { PRERELEASE: '' }],
        ['a flag that is not one', { PRERELEASE: 'yes' }],
        ['a branch', { REF_TYPE: 'branch', TAG: 'main' }],
        // Valid as a ref; inside a filter it would match every release.
        ['a tag of another shape', { TAG: 'v"or(.draft)or"', TEST_RELEASES: draft }],
        ['a tag with a path in it', { TAG: 'v0.2.0/../../x' }],
      ];

      for (const [reason, extra] of refusals) {
        const result = run(extra);

        assert.equal(result.status, 1, reason);
        assert.ok(
          result.calls.every(
            (call) => !/uploads\.github|-X (?:PATCH|DELETE)|tag_name=/u.test(call),
          ),
          reason,
        );
      }

      // A filter given the hostile tag as data, as the step gives it, matches no release of it.
      assert.equal(
        spawnSync('jq', ['-r', '.[] | select(.tag_name == env.TAG) | .id'], {
          input: draft,
          env: { ...process.env, TAG: 'v"or(.draft)or"' },
          encoding: 'utf8',
        }).stdout,
        '',
      );

      // An upload that fails stops the step with the release still a draft.
      const failed = run({ TEST_RELEASES: draft, TEST_FAIL: container });

      assert.equal(failed.status, 1);
      assert.ok(failed.calls.some((call) => call.includes(`name=${nuget}`)));
      assert.ok(failed.calls.every((call) => !call.includes('-X PATCH')));
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });

  it('publish nothing when any entry of the plan is bad, not the entries before it', function () {
    if (process.platform === 'win32') {
      // The step runs on Linux; Windows has no bash to run it with here.
      this.skip();
    }

    const text = workflowText('publish.yml');
    const pattern = /^ {2}VSIX_FILE: '([^']+)'$/mu.exec(text)?.[1];
    assert.ok(pattern);
    const marketplace = runOf(
      job('publish.yml', 'publish'),
      'Publish to Visual Studio Marketplace',
    );
    const openVsx = runOf(job('publish.yml', 'publish'), 'Publish to Open VSX');
    const folder = mkdtempSync(path.join(os.tmpdir(), 'publish-step-'));

    try {
      // A stand-in `npx` that writes down each command it is given and publishes nothing.
      const log = path.join(folder, 'published.txt');
      writeFileSync(path.join(folder, 'npx'), `#!/bin/sh\necho "$*" >> '${log}'\n`, {
        mode: 0o755,
      });

      const run = (plan: string, script = marketplace, extra: Record<string, string> = {}) => {
        rmSync(log, { force: true });
        // Whatever the machine running the tests has set, the step sees no ovsx variable.
        const env = Object.fromEntries(
          Object.entries(process.env).filter(([key]) => !key.startsWith('OVSX_')),
        );
        const result = spawnSync('bash', ['-e', '-c', script], {
          env: {
            ...env,
            PATH: `${folder}${path.delimiter}${process.env.PATH ?? ''}`,
            PLAN: plan,
            VSIX_FILE: pattern,
            ATTEMPT: '1',
            PLANNED: '1',
            ...extra,
          },
          encoding: 'utf8',
        });

        return {
          status: result.status,
          published: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [],
        };
      };

      const container = 'top-marks-package-managers-0.1.0.vsix';
      const nuget = 'top-marks-nuget-package-manager-0.2.0.vsix';
      const ovsxFlags = '--registryUrl https://open-vsx.org --oidcAudience https://open-vsx.org';

      assert.deepEqual(run(`pre-release:${container} release:${nuget}`), {
        status: 0,
        published: [
          `--no-install vsce publish --oidc --pre-release --packagePath dist/${container}`,
          `--no-install vsce publish --oidc --packagePath dist/${nuget}`,
        ],
      });

      assert.deepEqual(run(`pre-release:${container} release:${nuget}`, openVsx), {
        status: 0,
        published: [
          `--no-install ovsx publish ${ovsxFlags} --trusted-publishing --packagePath dist/${container}`,
          `--no-install ovsx publish ${ovsxFlags} --trusted-publishing --packagePath dist/${nuget}`,
        ],
      });

      // A second attempt that kept the first's plan skips what the first published.
      assert.deepEqual(run(`release:${nuget}`, marketplace, { ATTEMPT: '2' }), {
        status: 0,
        published: [
          `--no-install vsce publish --oidc --skip-duplicate --packagePath dist/${nuget}`,
        ],
      });
      assert.deepEqual(run(`release:${nuget}`, openVsx, { ATTEMPT: '2' }), {
        status: 0,
        published: [
          `--no-install ovsx publish ${ovsxFlags} --trusted-publishing --skip-duplicate --packagePath dist/${nuget}`,
        ],
      });

      for (const script of [marketplace, openVsx]) {
        // A second attempt that planned again (the build ran again) publishes its plan as it is.
        assert.deepEqual(
          run(`release:${nuget}`, script, { ATTEMPT: '2', PLANNED: '2' }).published,
          [
            script === marketplace
              ? `--no-install vsce publish --oidc --packagePath dist/${nuget}`
              : `--no-install ovsx publish ${ovsxFlags} --trusted-publishing --packagePath dist/${nuget}`,
          ],
        );
        // An attempt that is not one stops the step, rather than publishing as if it were.
        for (const [attempt, planned] of [
          ['', '1'],
          ['x', '1'],
          ['0', '1'],
          ['2', ''],
          ['2', '-1'],
          ['1', '2'],
          ['01', '1'],
          ['2 ', '1'],
        ]) {
          assert.deepEqual(
            run(`release:${nuget}`, script, { ATTEMPT: attempt ?? '', PLANNED: planned ?? '' }),
            { status: 1, published: [] },
            `${attempt ?? ''}/${planned ?? ''}`,
          );
        }
      }

      for (const script of [marketplace, openVsx]) {
        for (const bad of [
          'release:../secret.vsix',
          'release:top-marks-nuget-package-manager-0.02.0.vsix',
          'beta:top-marks-nuget-package-manager-0.2.0.vsix',
          `release:${nuget};id`,
        ]) {
          assert.deepEqual(
            run(`pre-release:${container} ${bad}`, script),
            { status: 1, published: [] },
            bad,
          );
        }
        // A registry that has every version already is left alone; the check refuses a run in
        // which neither registry publishes anything.
        assert.deepEqual(run('', script), { status: 0, published: [] });
      }

      // Any `OVSX_` variable could steer ovsx away from trusted publishing to Open VSX, so stops the
      // step, even an empty one or one ovsx does not read today.
      for (const name of [
        'OVSX_PAT',
        'OVSX_ID_TOKEN',
        'OVSX_REGISTRY_URL',
        'OVSX_OIDC_AUDIENCE',
        'OVSX_USERNAME',
        'OVSX_PASSWORD',
        'OVSX_SOMETHING_NEW',
      ]) {
        assert.deepEqual(
          run(`pre-release:${container}`, openVsx, { [name]: 'x' }),
          { status: 1, published: [] },
          name,
        );
      }
      assert.deepEqual(run(`pre-release:${container}`, openVsx, { OVSX_PAT: '' }), {
        status: 1,
        published: [],
      });
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
