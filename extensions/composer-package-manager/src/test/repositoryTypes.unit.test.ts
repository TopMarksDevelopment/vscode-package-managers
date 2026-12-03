import assert from 'node:assert/strict';

import { planAddSource } from '../extension/changePlan';
import { checkSourceExpectation } from '../extension/changeRun';
import { buildInvocation, commandAddress } from '../extension/composerCommands';
import { parseRepositories } from '../extension/repositories';
import { projectOf } from './support/projects';

const PLANTED = 'PLANTED-type-S3CR3T-6c1d';
const app = projectOf('app', []);

describe('the address of a vcs repository', () => {
  const href = (value: string) => {
    const address = commandAddress(value, 'vcs');
    return address.ok ? address.href : address.reason;
  };

  it('is an https or ssh URL, or the scp-like form, taken as written', () => {
    assert.equal(href('https://github.com/acme/x.git'), 'https://github.com/acme/x.git');
    assert.equal(href(' https://GitHub.com/acme/x '), 'https://github.com/acme/x');
    assert.equal(
      href('ssh://git@git.acme.test:2222/acme/x.git'),
      'ssh://git@git.acme.test:2222/acme/x.git',
    );
    assert.equal(href('git@github.com:acme/x.git'), 'git@github.com:acme/x.git');
  });

  it('refuses anything else, and anything that carries a secret or could be read as an option', () => {
    for (const value of [
      '',
      'not a url',
      'http://github.com/acme/x.git',
      'git://github.com/acme/x.git',
      'file:///srv/x.git',
      'ext::sh -c calc',
      '--upload-pack=calc',
      '-git@github.com:acme/x.git',
      `https://deploy:${PLANTED}@github.com/acme/x.git`,
      `https://${PLANTED}@github.com/acme/x.git`,
      `ssh://git:${PLANTED}@git.acme.test/x.git`,
      `git@github.com:acme/${PLANTED}?x=1`,
      `https://github.com/acme/${PLANTED}%20x`,
      `https://github.com/acme/${PLANTED}"`,
      `https://github.com/acme/${PLANTED}&x`,
    ]) {
      const address = commandAddress(value, 'vcs');

      assert.equal(address.ok, false, value.slice(0, 40));
      assert.equal(JSON.stringify(address).includes(PLANTED), false, value.slice(0, 40));
    }
  });

  it('is passed to Composer as a vcs repository, with nothing else', () => {
    assert.deepEqual(
      buildInvocation('/opt/composer', {
        address: 'git@github.com:acme/x.git',
        id: 'fork',
        repositoryType: 'vcs',
        type: 'addRepository',
      }),
      {
        args: [
          'config',
          '--no-interaction',
          '--no-ansi',
          'repositories.fork',
          'vcs',
          'git@github.com:acme/x.git',
        ],
        command: '/opt/composer',
      },
    );
  });
});

describe('the folder of a path repository', () => {
  const folder = (value: string) => {
    const address = commandAddress(value, 'path');
    return address.ok ? address.href : address.reason;
  };

  it('is relative or absolute, with a star allowed, and kept as written', () => {
    for (const value of [
      '../packages/*',
      'packages/my pkg',
      '/srv/packages/x',
      'C:\\work\\packages\\*',
    ]) {
      assert.equal(folder(value), value);
    }

    assert.equal(folder('  ../x  '), '../x');
  });

  it('refuses a URL, an option, a character cmd.exe would act on, and a trailing backslash', () => {
    for (const value of [
      '',
      '   ',
      '-rf',
      '--global',
      'https://github.com/acme/x',
      'file:///srv/x',
      'C:\\work\\',
      '../x"y',
      '../%PATH%',
      '../x!y',
      '../a&b',
      '../a|b',
      '../a<b',
      '../a\nb',
      `../${'x'.repeat(600)}`,
    ]) {
      assert.equal(commandAddress(value, 'path').ok, false, JSON.stringify(value.slice(0, 30)));
    }
  });

  it('is passed to Composer as a path repository', () => {
    assert.deepEqual(
      buildInvocation('/opt/composer', {
        address: '../packages/*',
        id: 'local',
        repositoryType: 'path',
        type: 'addRepository',
      }).args,
      ['config', '--no-interaction', '--no-ansi', 'repositories.local', 'path', '../packages/*'],
    );
  });
});

describe('adding a vcs or path repository', () => {
  const add = (repositoryType: 'path' | 'vcs', address: string) =>
    planAddSource({
      address,
      id: 'extra',
      projects: [app],
      projectUri: app.uri,
      repositoryType,
      sources: [],
    });

  it('plans one step that names the type, and expects it back', () => {
    const [step] = add('vcs', 'git@github.com:acme/x.git').steps;

    assert.deepEqual(step?.change, {
      address: 'git@github.com:acme/x.git',
      id: 'extra',
      repositoryType: 'vcs',
      type: 'addRepository',
    });
    assert.deepEqual(step?.source, {
      address: 'git@github.com:acme/x.git',
      declared: true,
      id: 'extra',
      repositoryType: 'vcs',
    });
  });

  it('refuses with a reason that never repeats what was typed', () => {
    for (const [type, address] of [
      ['vcs', `https://deploy:${PLANTED}@github.com/acme/x.git`],
      ['vcs', `git://github.com/acme/${PLANTED}`],
      ['path', `https://github.com/acme/${PLANTED}`],
      ['path', `../${PLANTED}"`],
    ] as const) {
      const plan = add(type, address);

      assert.deepEqual(plan.steps, []);
      assert.equal(plan.skipped.length, 1);
      assert.equal(JSON.stringify(plan).includes(PLANTED), false, address.slice(0, 30));
    }
  });

  it('is judged by its type, and a git address by where it is', () => {
    const declared = (value: unknown) => new Map([[app.uri, parseRepositories(value)]]);
    const [vcs] = add('vcs', 'git@github.com:acme/x.git').steps;
    const [path] = add('path', '../packages/*').steps;

    assert.ok(vcs && path);
    assert.deepEqual(
      checkSourceExpectation(
        vcs,
        declared([{ name: 'extra', type: 'vcs', url: 'git@github.com:acme/x.git' }]),
      ),
      [],
    );
    assert.deepEqual(
      checkSourceExpectation(
        vcs,
        declared([{ name: 'extra', type: 'vcs', url: 'git@elsewhere.test:acme/x.git' }]),
      ),
      ['Composer wrote a different address for extra in app than the one chosen.'],
    );
    assert.deepEqual(
      checkSourceExpectation(
        path,
        declared([{ name: 'extra', type: 'path', url: '../packages/*' }]),
      ),
      [],
    );
    assert.deepEqual(
      checkSourceExpectation(path, declared([{ name: 'extra', type: 'path', url: '../other' }])),
      ['Composer wrote a different address for extra in app than the one chosen.'],
    );
    assert.deepEqual(
      checkSourceExpectation(
        path,
        declared([{ name: 'extra', type: 'composer', url: 'https://a.test/' }]),
      ),
      ['extra is declared in app as a composer repository, not a path one.'],
    );
  });
});
