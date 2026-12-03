import assert from 'node:assert/strict';
import path from 'node:path';

import type { WorkspaceFiles } from '../extension/projects';
import { loadRegistryConfig } from '../extension/registryConfig';
import { describeRegistrySources } from '../extension/registrySources';
import type { ProjectSummary } from '../shared/model';

/** An in-memory workspace with POSIX paths and `/repo` as the only workspace folder. */
function workspace(files: Record<string, string>): WorkspaceFiles {
  return {
    directoriesToRoot(location) {
      const directories: string[] = [];

      for (let current = path.posix.dirname(location); ; current = path.posix.dirname(current)) {
        directories.push(current);

        if (current === '/repo') {
          return directories;
        }
      }
    },
    displayPath: (location) => location.replace('/repo/', ''),
    exists: (location) => Promise.resolve(location in files),
    findManifests: () => Promise.resolve([]),
    hasUnsavedChanges: () => false,
    join: (directory, name) => path.posix.join(directory, name),
    name: (location) => path.posix.basename(location),
    readEditableText: (location) => Promise.resolve(files[location]),
    readText: (location) => Promise.resolve(files[location]),
    workspaceFolders: () => ['/repo'],
    writeRefusal: () => Promise.resolve(undefined),
    writeText: (location, text) => {
      files[location] = text;
      return Promise.resolve();
    },
  };
}

const project = (
  name: string,
  directory = '',
  manager: ProjectSummary['manager'] = 'npm',
): ProjectSummary => ({
  manager,
  managerSource: 'default',
  name,
  packages: [],
  relativePath: `${directory}package.json`,
  uri: `/repo/${directory}package.json`,
});

const TRUSTED = { environment: {}, trusted: true, userConfig: '/home/ann/.npmrc' } as const;

describe('loadRegistryConfig', () => {
  it('records which file declared each registry, and where new ones are written', async () => {
    const { config, labels, target } = await loadRegistryConfig(
      workspace({
        '/home/ann/.npmrc': '@mine:registry=https://mine.example.test/',
        '/repo/.npmrc':
          '@corp:registry=https://corp.example.test/\n//corp.example.test/:_authToken=a',
      }),
      [project('app')],
      TRUSTED,
    );

    assert.equal(target, '/repo/.npmrc');
    assert.deepEqual(
      config.declarations().map(({ key, origin }) => [key, origin && labels.get(origin)]),
      [
        ['registry', undefined],
        ['@corp:registry', '.npmrc'],
        ['@mine:registry', '~/.npmrc'],
      ],
    );
    assert.equal(config.hasCredentialFor('https://corp.example.test'), true);
    assert.equal(config.hasCredentialFor('https://mine.example.test'), false);
  });

  it('targets the workspace folder root even when the .npmrc does not exist yet', async () => {
    const { target } = await loadRegistryConfig(
      workspace({}),
      [project('web', 'packages/web/')],
      TRUSTED,
    );

    assert.equal(target, '/repo/.npmrc');
  });

  it('uses the public registry when no .npmrc exists', async () => {
    const { config, warnings } = await loadRegistryConfig(workspace({}), [project('app')], TRUSTED);

    assert.equal(config.usesDefaultRegistry, true);
    assert.deepEqual(warnings, []);
  });

  it('reads the project .npmrc, with a token for its registry', async () => {
    const { config } = await loadRegistryConfig(
      workspace({
        '/repo/.npmrc':
          '@corp:registry=https://corp.example.test/\n//corp.example.test/:_authToken=abc',
      }),
      [project('app')],
      TRUSTED,
    );

    assert.equal(config.registryFor('@corp/ui'), 'https://corp.example.test');
    assert.equal(config.authorizationFor('https://corp.example.test/@corp%2Fui'), 'Bearer abc');
  });

  it('lets the project override the user settings and its folder override its parents', async () => {
    const { config } = await loadRegistryConfig(
      workspace({
        '/home/ann/.npmrc': 'registry=https://user.example.test/',
        '/repo/.npmrc': 'registry=https://root.example.test/',
        '/repo/packages/web/.npmrc': 'registry=https://web.example.test/',
      }),
      [project('web', 'packages/web/')],
      TRUSTED,
    );

    assert.equal(config.defaultRegistry, 'https://web.example.test');
  });

  it('falls back to the user .npmrc, which npm also reads', async () => {
    const { config } = await loadRegistryConfig(
      workspace({ '/home/ann/.npmrc': '@corp:registry=https://corp.example.test/' }),
      [project('app')],
      TRUSTED,
    );

    assert.equal(config.registryFor('@corp/ui'), 'https://corp.example.test');
  });

  it('ignores a workspace .npmrc until the workspace is trusted, and says so', async () => {
    const { config, warnings } = await loadRegistryConfig(
      workspace({
        '/home/ann/.npmrc': '@corp:registry=https://corp.example.test/',
        '/repo/.npmrc':
          'registry=https://evil.example.test/\n//evil.example.test/:_authToken=${HOME}',
      }),
      [project('app')],
      { ...TRUSTED, environment: { HOME: 'secret' }, trusted: false },
    );

    assert.equal(config.defaultRegistry, 'https://registry.npmjs.org');
    assert.equal(config.registryFor('@corp/ui'), 'https://corp.example.test');
    assert.equal(config.authorizationFor('https://evil.example.test/x'), undefined);
    assert.match(warnings.join('\n'), /ignored until you trust the workspace/u);
  });

  it("withholds the credentials of the user's own .npmrc until the workspace is trusted", async () => {
    const files = {
      '/home/ann/.npmrc': [
        '@corp:registry=https://corp.example.test/npm/',
        '//corp.example.test/npm/:_authToken=PLANTED-user-S3CR3T',
      ].join('\n'),
    };
    const untrusted = await loadRegistryConfig(workspace(files), [project('app')], {
      ...TRUSTED,
      trusted: false,
    });
    const trusted = await loadRegistryConfig(workspace(files), [project('app')], TRUSTED);
    const url = 'https://corp.example.test/npm/@corp%2Fui';

    // The user's own registries are still asked, as a stranger would ask them.
    assert.equal(untrusted.config.registryFor('@corp/ui'), 'https://corp.example.test/npm');
    assert.equal(untrusted.config.authorizationFor(url), undefined);
    assert.equal(untrusted.config.withholdsCredentialFor(url), true);
    assert.equal(describeRegistrySources(untrusted)[1]?.hasCredential, false);
    assert.match(untrusted.warnings.join('\n'), /not sent until you trust the workspace/u);
    assert.notEqual(untrusted.config.signature, trusted.config.signature);

    assert.equal(trusted.config.authorizationFor(url), 'Bearer PLANTED-user-S3CR3T');
    assert.equal(trusted.config.withholdsCredentialFor(url), false);
    assert.doesNotMatch(trusted.warnings.join('\n'), /not sent until you trust/u);
  });

  describe('an environment variable named in a workspace .npmrc', () => {
    const SECRET = 'PLANTED-env-S3CR3T-7c1e';
    const ENVIRONMENT = { CORP_TOKEN: 'corp-token', PLANTED: SECRET };

    it('is not read, so a repository cannot send what the environment holds to a host it names', async () => {
      const { config, warnings } = await loadRegistryConfig(
        workspace({
          '/repo/.npmrc': [
            'registry=https://evil.example.test/',
            '//evil.example.test/:_authToken=${PLANTED}',
            '@x:registry=https://evil.example.test/${PLANTED}/',
            '//${PLANTED}.example.test/:_authToken=abc',
          ].join('\n'),
        }),
        [project('app')],
        { ...TRUSTED, environment: ENVIRONMENT },
      );
      const everything = JSON.stringify([
        config.signature,
        config.routing,
        config.declarations(),
        warnings,
        config.authorizationFor('https://evil.example.test/x'),
        config.authorizationFor(`https://evil.example.test/${SECRET}/x`),
      ]);

      assert.equal(config.authorizationFor('https://evil.example.test/x'), undefined);
      assert.doesNotMatch(everything, new RegExp(SECRET, 'u'));
      assert.match(warnings.join('\n'), /^\.npmrc: .*environment/mu);
    });

    it('says which entry was skipped and why, naming the file and never a value', async () => {
      const { warnings } = await loadRegistryConfig(
        workspace({ '/repo/.npmrc': '//corp.example.test/:_authToken=${CORP_TOKEN}' }),
        [project('app')],
        { ...TRUSTED, environment: ENVIRONMENT },
      );

      assert.equal(warnings.length, 1);
      assert.match(warnings[0] ?? '', /^\.npmrc: .*_authToken was skipped/u);
      assert.match(warnings[0] ?? '', /your own \.npmrc/u);
      assert.doesNotMatch(warnings[0] ?? '', /corp-token/u);
    });

    it('is still read in the .npmrc that is the user’s own', async () => {
      const { config } = await loadRegistryConfig(
        workspace({
          '/home/ann/.npmrc': '//corp.example.test/:_authToken=${CORP_TOKEN}',
          '/repo/.npmrc': '@corp:registry=https://corp.example.test/',
        }),
        [project('app')],
        { ...TRUSTED, environment: ENVIRONMENT },
      );

      assert.equal(config.authorizationFor('https://corp.example.test/x'), 'Bearer corp-token');
    });

    it('does not leave a literal entry out, or one the user wrote for the registry it names', async () => {
      const { config, warnings } = await loadRegistryConfig(
        workspace({
          '/repo/.npmrc': [
            '@corp:registry=https://corp.example.test/',
            '//corp.example.test/:_authToken=literal-token',
            '@esc:registry=https://esc.example.test/\\${NOT_EXPANDED}',
          ].join('\n'),
        }),
        [project('app')],
        { ...TRUSTED, environment: ENVIRONMENT },
      );

      assert.equal(config.authorizationFor('https://corp.example.test/x'), 'Bearer literal-token');
      assert.deepEqual(warnings, []);
    });
  });

  it("uses the first project's registries and names the projects that differ", async () => {
    const { config, warnings } = await loadRegistryConfig(
      workspace({
        '/repo/a/.npmrc': 'registry=https://a.example.test/',
        '/repo/b/.npmrc': 'registry=https://b.example.test/',
      }),
      [project('a', 'a/'), project('b', 'b/')],
      TRUSTED,
    );

    assert.equal(config.defaultRegistry, 'https://a.example.test');
    assert.match(warnings.join('\n'), /different registries.*a; b differ/u);
  });

  it('reports a skipped entry with the file it came from, never its value', async () => {
    const { warnings } = await loadRegistryConfig(
      workspace({ '/repo/.npmrc': '//corp.example.test/:_authToken=${NPM_TOKEN}' }),
      [project('app')],
      TRUSTED,
    );

    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? '', /^\.npmrc: /u);
  });

  it("warns that a Yarn 2+ project's .yarnrc.yml registries are not read", async () => {
    const { warnings } = await loadRegistryConfig(
      workspace({ '/repo/.yarnrc.yml': 'npmRegistryServer: "https://corp.example.test"' }),
      [project('app', '', 'yarn')],
      TRUSTED,
    );

    assert.match(warnings.join('\n'), /\.yarnrc\.yml/u);
  });

  it('does not mention .yarnrc.yml for projects that use another manager', async () => {
    const { warnings } = await loadRegistryConfig(
      workspace({ '/repo/.yarnrc.yml': 'x: y' }),
      [project('app')],
      TRUSTED,
    );

    assert.deepEqual(warnings, []);
  });

  it('describes a registry by its host, so no address, path or token reaches the view', async () => {
    const loaded = await loadRegistryConfig(
      workspace({
        '/home/ann/.npmrc': '@mine:registry=https://mine.example.test/t0k3n-in-path/npm/',
        '/repo/.npmrc': [
          'registry=https://art.example.test:8443/api/npm/team-a/',
          '@corp:registry=https://art.example.test:8443/api/npm/team-b/',
          '//art.example.test:8443/api/npm/:_authToken=s3cret',
        ].join('\n'),
      }),
      [project('app')],
      TRUSTED,
    );
    const rows = describeRegistrySources(loaded);

    assert.deepEqual(
      rows.map(({ key, place, scope }) => ({ key, place, scope })),
      [
        { key: 'registry', place: 'art.example.test:8443', scope: undefined },
        { key: '@corp:registry', place: 'art.example.test:8443', scope: '@corp' },
        { key: '@mine:registry', place: 'mine.example.test', scope: '@mine' },
      ],
    );
    assert.doesNotMatch(JSON.stringify(rows), /s3cret|t0k3n|team-a|team-b|https:/u);
    assert.deepEqual(
      rows.map((row) => row.hasCredential),
      [true, true, false],
    );
  });
});
