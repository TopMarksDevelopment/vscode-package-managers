import assert from 'node:assert/strict';

import { NO_AUTH, parseAuth } from '../extension/credentials';
import { discoverProjects } from '../extension/projects';
import { parseRepositories } from '../extension/repositories';
import { composeSources, INSECURE_LOCAL_REASON } from '../extension/sources';
import type { UserConfiguration } from '../extension/userConfiguration';
import { MemoryFiles } from './support/files';

const SECRET = 'tok-S3CR3T-9f2b';

const manifest = (value: Record<string, unknown>): string => JSON.stringify(value);
const authFor = (host: string, password = SECRET): unknown => ({
  'http-basic': { [host]: { password, username: 'deploy' } },
});

function user(overrides: Partial<UserConfiguration> = {}): UserConfiguration {
  return {
    environmentAuth: NO_AUTH,
    globalAuth: NO_AUTH,
    repositories: [],
    warnings: [],
    ...overrides,
  };
}

async function compose(
  files: Record<string, string>,
  options: { readonly trusted?: boolean; readonly user?: UserConfiguration } = {},
): Promise<Awaited<ReturnType<typeof composeSources>>> {
  const workspace = new MemoryFiles(new Map(Object.entries(files)));
  const discovery = await discoverProjects(workspace);

  return composeSources({
    declarations: discovery.declarations,
    files: workspace,
    projects: discovery.projects,
    trusted: options.trusted ?? true,
    user: options.user ?? user(),
  });
}

const APP = '/ws/app/composer.json';
const labels = (
  composed: Awaited<ReturnType<typeof composeSources>>,
  uri = '/ws/app/composer.json',
) => composed.byProject.get(uri)?.slots.map((slot) => slot.label);

describe('composeSources', () => {
  const PRIVATE = { type: 'composer', url: 'https://private.example.test' };

  it("puts the project's repositories first, then the global ones, then Packagist", async () => {
    const composed = await compose(
      { '/ws/app/composer.json': manifest({ name: 'app', repositories: { mine: PRIVATE } }) },
      {
        user: user({
          repositories: parseRepositories({ shared: { type: 'composer', url: 'https://g.test' } }),
        }),
      },
    );

    assert.deepEqual(labels(composed), ['mine', 'shared', 'Packagist']);
  });

  it('marks a project Packagist is switched off in, by itself or by the global config', async () => {
    const composed = await compose(
      {
        '/ws/a/composer.json': manifest({ name: 'a', repositories: { 'packagist.org': false } }),
        '/ws/b/composer.json': manifest({ name: 'b' }),
      },
      { user: user({ repositories: parseRepositories({ 'packagist.org': false }) }) },
    );

    assert.deepEqual(
      composed.projects.map((project) => [project.name, project.packagistDisabled]),
      [
        ['a', true],
        ['b', true],
      ],
    );
  });

  it('applies the global auth.json, then the project’s, then COMPOSER_AUTH, as Composer does', async () => {
    const host = 'private.example.test';
    const files = {
      '/ws/app/auth.json': JSON.stringify(authFor(host, 'project-pw')),
      '/ws/app/composer.json': manifest({ name: 'app', repositories: { mine: PRIVATE } }),
    };
    const url = 'https://private.example.test/packages.json';
    const basic = (password: string): string =>
      `Basic ${Buffer.from(`deploy:${password}`).toString('base64')}`;
    const globalAuth = parseAuth(authFor(host, 'global-pw'));

    const byGlobal = await compose(
      { '/ws/app/composer.json': files['/ws/app/composer.json'] },
      { user: user({ globalAuth }) },
    );
    const byProject = await compose(files, { user: user({ globalAuth }) });
    const byEnvironment = await compose(files, {
      user: user({ environmentAuth: parseAuth(authFor(host, 'env-pw')), globalAuth }),
    });

    assert.equal(byGlobal.byProject.get(APP)?.credentials.authorization(url), basic('global-pw'));
    assert.equal(byProject.byProject.get(APP)?.credentials.authorization(url), basic('project-pw'));
    assert.equal(byEnvironment.byProject.get(APP)?.credentials.authorization(url), basic('env-pw'));
  });

  it('gives each project the credentials of its own auth.json', async () => {
    const composed = await compose({
      '/ws/a/auth.json': JSON.stringify(authFor('private.example.test')),
      '/ws/a/composer.json': manifest({ name: 'a' }),
      '/ws/b/composer.json': manifest({ name: 'b' }),
    });
    const url = 'https://private.example.test/';

    assert.equal(composed.byProject.get('/ws/a/composer.json')?.credentials.has(url), true);
    assert.equal(composed.byProject.get('/ws/b/composer.json')?.credentials.has(url), false);
  });

  describe('in a workspace that is not trusted', () => {
    const files = {
      '/ws/app/auth.json': JSON.stringify(authFor('private.example.test')),
      '/ws/app/composer.json': manifest({ name: 'app', repositories: { mine: PRIVATE } }),
    };

    it("ignores the project's repositories and auth.json, and asks the user's own as a stranger", async () => {
      const composed = await compose(files, {
        trusted: false,
        user: user({
          globalAuth: parseAuth(authFor('g.example.test')),
          repositories: parseRepositories({ shared: { type: 'composer', url: 'https://g.test' } }),
        }),
      });
      const route = composed.byProject.get(APP);

      assert.deepEqual(labels(composed), ['shared', 'Packagist']);
      assert.equal(route?.ignored, 1);
      assert.equal(route?.credentials.has('https://private.example.test/'), false);
      // The user's own credential is known, so a 404 is not believed, but it is not sent.
      assert.equal(route?.credentials.has('https://g.example.test/'), false);
      assert.equal(route?.credentials.withholds('https://g.example.test/'), true);
      assert.equal(route?.credentials.withholds('https://private.example.test/'), false);
    });

    it('says the workspace’s own are ignored, naming the project and nothing else about them', async () => {
      const composed = await compose(files, { trusted: false });

      assert.equal(composed.warnings.length, 1);
      assert.match(composed.warnings[0] ?? '', /not trusted.*\(app\).*ignored/u);
      assert.doesNotMatch(
        JSON.stringify(composed.warnings),
        new RegExp(`${SECRET}|private\\.example`, 'u'),
      );
    });

    it('says nothing when the workspace declares no repository and has no auth.json', async () => {
      const composed = await compose(
        { '/ws/app/composer.json': manifest({ name: 'app' }) },
        { trusted: false },
      );

      assert.deepEqual(composed.warnings, []);
    });

    it('still honours a project switching Packagist off, which can only mean fewer requests', async () => {
      const composed = await compose(
        {
          '/ws/app/composer.json': manifest({
            name: 'app',
            repositories: { mine: PRIVATE, 'packagist.org': false },
          }),
        },
        { trusted: false },
      );

      assert.deepEqual(labels(composed), []);
      assert.equal(composed.projects[0]?.packagistDisabled, true);
      assert.equal(composed.byProject.get(APP)?.ignored, 1);
    });

    it('lists the workspace’s repositories as ignored, not queried and with no credential', async () => {
      const composed = await compose(files, { trusted: false });
      const row = composed.rows.find((entry) => entry.scope === 'project');

      assert.equal(row?.ignored, true);
      assert.equal(row?.queried, false);
      assert.equal(row?.hasCredential, false);
      assert.match(row?.reason ?? '', /Ignored until this workspace is trusted/u);
    });
  });

  describe('the rows of the Sources tab', () => {
    it('lists each declared repository with its id, type and project, then the global ones, then Packagist', async () => {
      const composed = await compose(
        {
          '/ws/app/composer.json': manifest({
            name: 'app',
            repositories: [
              { type: 'vcs', url: 'https://github.com/acme/x' },
              { ...PRIVATE, only: ['acme/*'] },
              { 'packagist.org': false },
            ],
          }),
          '/ws/lib/composer.json': manifest({ name: 'lib', repositories: { named: PRIVATE } }),
        },
        {
          user: user({
            repositories: parseRepositories({
              shared: { type: 'composer', url: 'https://g.test' },
            }),
          }),
        },
      );

      assert.deepEqual(
        composed.rows.map((row) => [row.scope, row.project?.name, row.id, row.type]),
        [
          ['project', 'app', undefined, 'vcs'],
          ['project', 'app', undefined, 'composer'],
          ['project', 'lib', 'named', 'composer'],
          ['global', undefined, 'shared', 'composer'],
          ['default', undefined, undefined, 'composer'],
        ],
      );
      assert.equal(composed.rows[1]?.options, 'only acme/*');
      assert.match(composed.rows[0]?.reason ?? '', /vcs repositories cannot be queried/u);
      assert.equal(composed.rows[2]?.queried, true);
    });

    it('says which repositories this view can remove: a composer, vcs or path one with an id Composer can be given, and no other', async () => {
      const composed = await compose(
        {
          '/ws/app/composer.json': manifest({
            name: 'app',
            repositories: [
              { name: 'listed', ...PRIVATE },
              PRIVATE,
              { name: 'forge', type: 'vcs', url: 'https://github.com/acme/x' },
              { name: 'folder', type: 'path', url: '../packages/*' },
              { name: 'zips', type: 'artifact', url: 'dist' },
              { name: 'has space', ...PRIVATE },
              { name: '12', ...PRIVATE },
            ],
          }),
          '/ws/lib/composer.json': manifest({ name: 'lib', repositories: { keyed: PRIVATE } }),
        },
        {
          user: user({
            repositories: parseRepositories({
              shared: { type: 'composer', url: 'https://g.test' },
            }),
          }),
        },
      );
      const reasons = composed.rows.map((row) => [
        row.scope,
        row.id ?? row.type,
        row.removeBlockedReason,
      ]);

      assert.deepEqual(reasons, [
        ['project', 'listed', undefined],
        [
          'project',
          'composer',
          'It is declared without an id, so Composer cannot name it to remove it. Edit composer.json.',
        ],
        ['project', 'forge', undefined],
        ['project', 'folder', undefined],
        [
          'project',
          'zips',
          'Only a composer, vcs or path repository is removed here. Edit composer.json.',
        ],
        [
          'project',
          'has space',
          'Its id is not one this view passes to Composer. Edit composer.json.',
        ],
        ['project', '12', 'Its id is not one this view passes to Composer. Edit composer.json.'],
        ['project', 'keyed', undefined],
        ['global', 'shared', 'This view does not edit the global config.json.'],
        ['default', 'composer', undefined],
      ]);
    });

    it('never repeats an address in the reason a repository cannot be removed', async () => {
      const composed = await compose({
        '/ws/app/composer.json': manifest({
          name: 'app',
          repositories: [
            { type: 'composer', url: `https://deploy:${SECRET}@private.example.test` },
            { name: 'forge', type: 'vcs', url: `https://private.example.test/x.git?key=${SECRET}` },
          ],
        }),
      });

      assert.doesNotMatch(
        JSON.stringify(composed.rows.map((row) => row.removeBlockedReason)),
        new RegExp(`${SECRET}|private\\.example`, 'u'),
      );
    });

    it('shows Packagist as enabled unless every project switches it off, and names where it is off', async () => {
      const off = { repositories: { 'packagist.org': false } };
      const some = await compose({
        '/ws/a/composer.json': manifest({ name: 'a', ...off }),
        '/ws/b/composer.json': manifest({ name: 'b' }),
      });
      const every = await compose({ '/ws/a/composer.json': manifest({ name: 'a', ...off }) });
      const none = await compose({});
      const packagist = (composed: typeof some) => composed.rows.at(-1);

      assert.equal(packagist(some)?.enabled, true);
      assert.equal(packagist(some)?.reason, 'Switched off in a.');
      assert.equal(packagist(every)?.enabled, false);
      assert.equal(packagist(none)?.enabled, true);
    });

    it('says only that a credential exists for the host of a repository, never what it is', async () => {
      const composed = await compose(
        {
          '/ws/app/auth.json': JSON.stringify(authFor('private.example.test')),
          '/ws/app/composer.json': manifest({
            name: 'app',
            repositories: {
              mine: PRIVATE,
              other: { type: 'composer', url: 'https://other.example.test' },
            },
          }),
        },
        { user: user({}) },
      );

      assert.deepEqual(
        composed.rows.filter((row) => row.scope === 'project').map((row) => row.hasCredential),
        [true, false],
      );
    });

    it('says an http repository on this machine is asked by lookups but refused by Composer, and says nothing of an https one', async () => {
      const composed = await compose({
        '/ws/app/composer.json': manifest({
          name: 'app',
          repositories: {
            local: { type: 'composer', url: 'http://127.0.0.1:8080/' },
            secure: { type: 'composer', url: 'https://repo.acme.test/' },
          },
        }),
      });

      assert.deepEqual(
        composed.rows.filter((row) => row.scope === 'project').map((row) => [row.id, row.reason]),
        [
          ['local', INSECURE_LOCAL_REASON],
          ['secure', undefined],
        ],
      );
    });

    it('holds no address and no secret in anything the webview is sent', async () => {
      const composed = await compose(
        {
          '/ws/app/auth.json': JSON.stringify(authFor('private.example.test')),
          '/ws/app/composer.json': manifest({
            name: 'app',
            repositories: [
              {
                type: 'composer',
                url: `https://deploy:${SECRET}@private.example.test/path?token=${SECRET}`,
              },
              { type: 'vcs', url: `https://private.example.test/acme/x.git?key=${SECRET}` },
              { ...PRIVATE },
            ],
          }),
        },
        { user: user({ globalAuth: parseAuth(authFor('g.example.test')) }) },
      );
      const sent = JSON.stringify({
        projects: composed.projects,
        rows: composed.rows,
        warnings: composed.warnings,
      });

      assert.doesNotMatch(sent, new RegExp(SECRET, 'u'));
      assert.doesNotMatch(sent, /g\.example\.test|deploy|token=|key=|acme\/x/u);
      // Where each repository is, by its host, is all of an address a row carries.
      assert.deepEqual(
        composed.rows.filter((row) => row.scope === 'project').map((row) => row.place),
        ['private.example.test', 'private.example.test', 'private.example.test'],
      );
    });

    it('refuses an address that holds a user name or password, and says why without repeating it', async () => {
      const composed = await compose({
        '/ws/app/composer.json': manifest({
          name: 'app',
          repositories: {
            r: { type: 'composer', url: `https://deploy:${SECRET}@private.example.test` },
          },
        }),
      });

      assert.equal(composed.rows[0]?.queried, false);
      assert.match(
        composed.rows[0]?.reason ?? '',
        /user name or password, which belong in auth\.json/u,
      );
      assert.doesNotMatch(JSON.stringify(composed.rows), new RegExp(SECRET, 'u'));
    });
  });

  it('ignores an auth.json that is not JSON, with a warning that does not quote it', async () => {
    const composed = await compose({
      '/ws/app/auth.json': `{"http-basic": {"a.test": {"password": "${SECRET}"} oops`,
      '/ws/app/composer.json': manifest({ name: 'app' }),
    });

    assert.deepEqual(composed.warnings, ['app/auth.json is not valid JSON, so it is ignored.']);
    assert.doesNotMatch(JSON.stringify(composed.warnings), new RegExp(SECRET, 'u'));
  });
});
