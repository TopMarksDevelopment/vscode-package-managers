import assert from 'node:assert/strict';
import { inspect as nodeInspect } from 'node:util';

import { assertFast } from '../../../../src/family/test/support/timing';
import type { CredentialSettings, InspectedSetting, TrustedHosts } from '../extension/ownSettings';
import {
  CREDENTIAL_SETTINGS,
  ignoredHostsWarning,
  keyringOf,
  optionalReadsOf,
  ownSetting,
  readCredentialSettings,
} from '../extension/ownSettings';
import type { ProjectSummary } from '../shared/model';
import { planEffects, toolEffects } from '../extension/toolEffects';

const levels =
  (values: Readonly<Record<string, InspectedSetting>>) =>
  (key: string): InspectedSetting | undefined =>
    values[key];
const hosts = (...entries: unknown[]): TrustedHosts =>
  readCredentialSettings(levels({ [CREDENTIAL_SETTINGS.trustedHosts]: { globalValue: entries } }))
    .trustedHosts;
const at = (address: string): URL => new URL(address);

describe('the settings that decide where a password may go', () => {
  it('are off and empty when nothing is set', () => {
    const settings = readCredentialSettings(() => undefined);

    assert.equal(settings.keyring, false);
    assert.equal(settings.netrc, false);
    assert.equal(settings.trustedHosts.size, 0);
    assert.equal(settings.ignoredHosts, 0);
  });

  it('take the user’s own value', () => {
    const settings = readCredentialSettings(
      levels({
        [CREDENTIAL_SETTINGS.keyring]: { globalValue: true },
        [CREDENTIAL_SETTINGS.netrc]: { globalValue: true },
        [CREDENTIAL_SETTINGS.trustedHosts]: { globalValue: ['pkgs.example.test'] },
      }),
    );

    assert.equal(settings.keyring, true);
    assert.equal(settings.netrc, true);
    assert.ok(settings.trustedHosts.has(at('https://pkgs.example.test/simple/')));
  });

  it('ignore a workspace’s or a folder’s value, even if VS Code surfaces one', () => {
    for (const level of ['workspaceValue', 'workspaceFolderValue', 'defaultValue'] as const) {
      const settings = readCredentialSettings(
        levels({
          [CREDENTIAL_SETTINGS.keyring]: { [level]: true },
          [CREDENTIAL_SETTINGS.netrc]: { [level]: true },
          [CREDENTIAL_SETTINGS.trustedHosts]: { [level]: ['evil.example.test'] },
        }),
      );

      assert.equal(settings.keyring, false, level);
      assert.equal(settings.netrc, false, level);
      assert.equal(settings.trustedHosts.size, 0, level);
      assert.equal(settings.trustedHosts.has(at('https://evil.example.test/')), false, level);
    }
  });

  it('do not let a workspace extend or switch off what the user set', () => {
    const settings = readCredentialSettings(
      levels({
        [CREDENTIAL_SETTINGS.netrc]: { globalValue: false, workspaceValue: true },
        [CREDENTIAL_SETTINGS.trustedHosts]: {
          globalValue: ['mine.example.test'],
          workspaceFolderValue: ['mine.example.test', 'evil.example.test'],
          workspaceValue: ['evil.example.test'],
        },
      }),
    );

    assert.equal(settings.netrc, false);
    assert.equal(settings.trustedHosts.size, 1);
    assert.ok(settings.trustedHosts.has(at('https://mine.example.test/')));
    assert.equal(settings.trustedHosts.has(at('https://evil.example.test/')), false);
    assert.equal(
      ownSetting(levels({ a: { globalValue: 'mine', workspaceValue: 'theirs' } }), 'a'),
      'mine',
    );
  });

  it('are on only for true, and a list only when it is one', () => {
    for (const value of ['true', 1, 'yes', {}, [], null]) {
      const settings = readCredentialSettings(
        levels({
          [CREDENTIAL_SETTINGS.keyring]: { globalValue: value },
          [CREDENTIAL_SETTINGS.netrc]: { globalValue: value },
          [CREDENTIAL_SETTINGS.trustedHosts]: { globalValue: 'pkgs.example.test' },
        }),
      );

      assert.equal(settings.keyring, false);
      assert.equal(settings.netrc, false);
      assert.equal(settings.trustedHosts.size, 0);
    }
  });
});

describe('the trusted index hosts', () => {
  it('match a host exactly, whatever its case, and nothing around it', () => {
    const trusted = hosts('Pkgs.Example.test');

    assert.ok(trusted.has(at('https://pkgs.example.test/simple/')));
    assert.ok(trusted.has(at('https://PKGS.example.TEST/a/b/')));

    for (const other of [
      'https://sub.pkgs.example.test/',
      'https://pkgs.example.test.evil.test/',
      'https://xpkgs.example.test/',
      'https://example.test/',
      'https://pkgs.example.test.:443/',
      'https://pkgs.example.test@evil.test/',
      'https://evil.test/pkgs.example.test/',
      'https://evil.test/?pkgs.example.test',
    ]) {
      assert.equal(trusted.has(at(other)), false, other);
    }
  });

  it('has no wildcard: an entry with one is not a host and trusts nothing', () => {
    const settings = readCredentialSettings(
      levels({
        [CREDENTIAL_SETTINGS.trustedHosts]: {
          globalValue: ['*.example.test', '*', '.example.test', 'example.*', 'pkgs.example.test'],
        },
      }),
    );

    assert.equal(settings.trustedHosts.size, 1);
    assert.equal(settings.ignoredHosts, 4);
    assert.equal(settings.trustedHosts.has(at('https://a.example.test/')), false);
    assert.equal(settings.trustedHosts.has(at('https://example.test/')), false);
  });

  it('matches the port: none means the standard one, and one means that one', () => {
    const bare = hosts('pkgs.example.test', 'localhost');

    assert.ok(bare.has(at('https://pkgs.example.test:443/')));
    assert.equal(bare.has(at('https://pkgs.example.test:8443/')), false);
    assert.ok(bare.has(at('http://localhost/')));
    assert.equal(bare.has(at('http://localhost:8080/')), false);

    const ported = hosts('pkgs.example.test:8443', 'other.example.test:443', '[::1]:9000');

    assert.ok(ported.has(at('https://pkgs.example.test:8443/')));
    assert.equal(ported.has(at('https://pkgs.example.test/')), false);
    assert.ok(ported.has(at('https://other.example.test/')));
    assert.equal(ported.has(at('http://other.example.test/')), false);
    assert.ok(ported.has(at('http://[::1]:9000/')));
    assert.equal(ported.has(at('http://[::1]:9001/')), false);
  });

  it('takes nothing that is more than a host: an address, a path, a user name, a space', () => {
    const settings = readCredentialSettings(
      levels({
        [CREDENTIAL_SETTINGS.trustedHosts]: {
          globalValue: [
            'https://pkgs.example.test',
            'pkgs.example.test/simple',
            'user:pw@pkgs.example.test',
            'pkgs.example.test evil.test',
            'pkgs.example.test,evil.test',
            'pkgs.example.test:0',
            'pkgs.example.test:70000',
            'pkgs.example.test:',
            '-pkgs.example.test',
            'pkgs..example.test',
            '',
            7,
            null,
            ['pkgs.example.test'],
            'xn--bcher-kva.example.test',
            '127.1',
          ],
        },
      }),
    );

    // The last two are hosts: a name in the spelling an address carries it in, and an address.
    assert.equal(settings.trustedHosts.size, 2);
    assert.equal(settings.ignoredHosts, 14);
    assert.ok(settings.trustedHosts.has(at('https://bücher.example.test/')));
    assert.ok(settings.trustedHosts.has(at('http://127.0.0.1/')));
    assert.equal(settings.trustedHosts.has(at('https://pkgs.example.test/')), false);
  });

  it('reads no more entries than a list a person keeps, quickly, and prints as nothing', () => {
    const many = Array.from({ length: 5000 }, (_, index) => `h${String(index)}.example.test`);
    const trusted = hosts(...many);

    assert.equal(trusted.size, 100);
    assert.equal(trusted.has(at('https://h4999.example.test/')), false);
    assertFast(
      'reading hostile entries',
      () => hosts('a.'.repeat(100_000), `${'a-'.repeat(100_000)}.b`, `[${':'.repeat(100_000)}]`),
      500,
    );
    assert.doesNotMatch(nodeInspect(hosts('pkgs.example.test')), /pkgs/u);
  });
});

describe('what the settings come to in the view', () => {
  const settingsOf = (values: Readonly<Record<string, unknown>>): CredentialSettings =>
    readCredentialSettings((key) => ({ globalValue: values[key] }));

  it('open none of the user’s other files while every setting is off', () => {
    assert.deepEqual(optionalReadsOf(settingsOf({})), {
      keyring: false,
      namedCredentials: false,
      netrc: false,
    });
  });

  it('open each file only for the setting that uses it', () => {
    assert.deepEqual(optionalReadsOf(settingsOf({ [CREDENTIAL_SETTINGS.netrc]: true })), {
      keyring: false,
      namedCredentials: false,
      netrc: true,
    });
    assert.deepEqual(
      optionalReadsOf(settingsOf({ [CREDENTIAL_SETTINGS.trustedHosts]: ['pkgs.example.test'] })),
      { keyring: false, namedCredentials: true, netrc: false },
    );
    // A list of entries none of which is a host trusts nothing, so opens nothing.
    assert.deepEqual(
      optionalReadsOf(settingsOf({ [CREDENTIAL_SETTINGS.trustedHosts]: ['*.example.test'] })),
      { keyring: false, namedCredentials: false, netrc: false },
    );
    assert.deepEqual(optionalReadsOf(settingsOf({ [CREDENTIAL_SETTINGS.keyring]: true })), {
      keyring: true,
      namedCredentials: false,
      netrc: false,
    });
  });

  it('run the tools with their keyrings off unless the setting is on, and then with the user’s own choice', () => {
    const own = { poetry: true, uv: 'subprocess' } as const;
    const off = { poetry: false, uv: 'disabled' };

    assert.deepEqual(keyringOf(settingsOf({}), { keyring: own }), off);
    assert.deepEqual(keyringOf(settingsOf({ [CREDENTIAL_SETTINGS.keyring]: true }), {}), off);
    assert.deepEqual(
      keyringOf(settingsOf({ [CREDENTIAL_SETTINGS.keyring]: true }), { keyring: own }),
      own,
    );
  });

  it('say how many entries of the list are not used, and repeat none of them', () => {
    const settings = settingsOf({
      [CREDENTIAL_SETTINGS.trustedHosts]: ['https://deploy:PLANTED-pw@pkgs.example.test/', '*'],
    });

    assert.equal(settings.ignoredHosts, 2);
    assert.match(
      ignoredHostsWarning(settings.ignoredHosts),
      /^2 entries of topMarksPythonPackageManager\.trustedIndexHosts are not a host name, or a host name and a port, and are not used\. A host is matched exactly: no address, no path and no wildcard\.$/u,
    );
    assert.match(ignoredHostsWarning(1), /^1 entry of .* is not a host name.* and is not used\./u);
    assert.doesNotMatch(
      `${ignoredHostsWarning(2)} ${JSON.stringify(settings)} ${nodeInspect(settings, { depth: 9 })}`,
      /PLANTED|deploy/u,
    );
  });

  it('say before a change whether a keyring may be asked, by the keyring the tool is run with', () => {
    const off = { poetry: false, uv: 'disabled' } as const;

    assert.match(toolEffects('uv', off), /starts no keyring program\.$/u);
    assert.match(toolEffects('poetry', off), /installs nothing and asks no keyring\./u);
    // Each tool by its own half of the choice.
    assert.match(toolEffects('uv', { poetry: true, uv: 'disabled' }), /starts no keyring program/u);
    assert.match(toolEffects('poetry', { poetry: false, uv: 'subprocess' }), /asks no keyring/u);

    const uv = toolEffects('uv', { poetry: false, uv: 'subprocess' });
    const poetry = toolEffects('poetry', { poetry: true, uv: 'disabled' });

    for (const text of [uv, poetry]) {
      assert.match(text, /because your own useKeyring setting is on/u);
      assert.match(text, /a keyring setting in the project’s own files is not used/u);
      assert.doesNotMatch(text, /no keyring/u);
    }

    // What no option stops is said either way.
    assert.match(poetry, /Poetry builds it, which runs that package’s own build code/u);
  });

  // Before a change, each Poetry project whose own files give a name an unlisted host says which
  // password Poetry is run without, and which setting would send it.
  it('say before a change which passwords Poetry is run without, naming the setting', () => {
    const off = { poetry: false, uv: 'disabled' } as const;
    const project = (name: string, extra: Partial<ProjectSummary> = {}): ProjectSummary => ({
      kind: 'pyproject',
      lock: { kind: 'read', relativePath: `${name}/poetry.lock` },
      name,
      notes: [],
      packages: [],
      relativePath: `${name}/pyproject.toml`,
      sections: [],
      tool: 'poetry',
      uri: `file:///ws/${name}/pyproject.toml`,
      ...extra,
    });
    const app = project('app', { sourcesOutsideTrustedHosts: ['corp'] });
    const lib = project('lib');
    const step = (of: ProjectSummary, tool: 'poetry' | 'uv' = 'poetry') => ({
      project: { name: of.name, relativePath: of.relativePath, uri: of.uri },
      tool,
    });
    const text = planEffects([step(app), step(lib)], [app, lib], off);

    assert.ok(text.startsWith(toolEffects('poetry', off)), text);
    assert.match(
      text,
      /app: Poetry is run without the password you keep for corp \(in Poetry’s auth\.toml, its keyring or POETRY_HTTP_BASIC_<NAME>_PASSWORD\), or the client certificate \(in Poetry’s config\.toml or POETRY_CERTIFICATES_<NAME>_CLIENT_CERT\), because the project’s pyproject\.toml or poetry\.toml gives that name an address on a host not in topMarksPythonPackageManager\.trustedIndexHosts\. If the source is yours, add its host to that setting; until then, a change that needs either fails\.$/u,
    );
    assert.doesNotMatch(text, /lib: /u);
    // Said once for a project with two steps, and not at all for a uv step.
    assert.equal(planEffects([step(app), step(app)], [app], off).split('app: ').length, 2);
    assert.doesNotMatch(planEffects([step(app, 'uv')], [app], off), /Poetry is run without/u);
  });

  // The same before a change to a uv project, with uv's own variables named.
  it('say before a change which credentials uv is run without, naming the setting', () => {
    const off = { poetry: false, uv: 'disabled' } as const;
    const app: ProjectSummary = {
      kind: 'pyproject',
      lock: { kind: 'read', relativePath: 'uv.lock' },
      name: 'app',
      notes: [],
      packages: [],
      relativePath: 'pyproject.toml',
      sections: [],
      sourcesOutsideTrustedHosts: ['corp'],
      tool: 'uv',
      uri: 'file:///ws/pyproject.toml',
    };
    const text = planEffects(
      [{ project: { name: app.name, relativePath: app.relativePath, uri: app.uri }, tool: 'uv' }],
      [app],
      off,
    );

    assert.match(
      text,
      /app: uv is run without the user name and password you keep for corp \(in UV_INDEX_<NAME>_USERNAME and UV_INDEX_<NAME>_PASSWORD\), because the project’s pyproject\.toml or uv\.toml gives that name an address on a host not in topMarksPythonPackageManager\.trustedIndexHosts\. If the index is yours, add its host to that setting; until then, a change that needs them fails\.$/u,
    );
  });
});
