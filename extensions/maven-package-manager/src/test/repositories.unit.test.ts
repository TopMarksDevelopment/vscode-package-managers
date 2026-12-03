import assert from 'node:assert/strict';
import path from 'node:path';

import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { isCentralHost, RemoteRepository } from '../extension/repositories';
import { RepositoryMetadata } from '../extension/repositoryMetadata';
import { RepositoryFiles, RepositoryPoms } from '../extension/repositoryPoms';
import { buildSources } from '../extension/sources';
import { readUserSettings } from '../extension/userSettings';

const SECRET = 'PLANTED-S3CR3T';
// Joined as `readUserSettings` joins it, so the planted file is the one read on Windows too.
const USER = path.join('/home/me', '.m2', 'settings.xml');

function answer(status: number, text = '', extra: Partial<HttpResponse> = {}): HttpResponse {
  return {
    json: () => Promise.reject(new Error('not JSON')),
    status,
    text: () => Promise.resolve(text),
    ...extra,
  };
}

const metadata = (versions: readonly string[]): string =>
  `<metadata><groupId>g</groupId><artifactId>a</artifactId><versioning><versions>${versions
    .map((version) => `<version>${version}</version>`)
    .join('')}</versions></versioning></metadata>`;

/** A repository world: the user's settings, and what each host answers. */
async function world(
  settingsXml: string | undefined,
  hosts: Readonly<Record<string, (path: string) => HttpResponse>>,
  trusted = true,
): Promise<{
  readonly asked: { authorization?: string; options: unknown; url: string }[];
  readonly files: RepositoryFiles;
}> {
  const asked: { authorization?: string; options: unknown; url: string }[] = [];
  const http: HttpClient = (url, options) => {
    const { host, pathname } = new URL(url);
    const authorization = options?.headers?.authorization;

    asked.push({ options, url, ...(authorization ? { authorization } : {}) });
    return Promise.resolve(hosts[host]?.(pathname) ?? answer(404));
  };
  const settings = await readUserSettings({
    env: {},
    home: '/home/me',
    readFile: (location) => Promise.resolve(location === USER ? settingsXml : undefined),
    trusted,
  });
  const files = new RepositoryFiles(http);

  files.setRoute(settings.repositories);
  return { asked, files };
}

const MIRROR = `<settings><mirrors><mirror><id>corp</id><mirrorOf>*</mirrorOf><url>https://nexus.example.test/m/</url></mirror></mirrors><servers><server><id>corp</id><username>deploy</username><password>${SECRET}</password></server></servers></settings>`;
const PROFILE = `<settings><profiles><profile><id>p</id><repositories><repository><id>corp</id><url>https://repo.example.test/r/</url></repository></repositories></profile></profiles><activeProfiles><activeProfile>p</activeProfile></activeProfiles><servers><server><id>corp</id><username>deploy</username><password>${SECRET}</password></server></servers></settings>`;

describe('the repositories the user’s settings name', () => {
  it('asks the mirror in Central’s place, with its credential, and nothing else', async () => {
    const { asked, files } = await world(MIRROR, {
      'nexus.example.test': () => answer(200, metadata(['1.0', '2.0'])),
    });
    const found = await new RepositoryMetadata(files).versions('g', 'a');

    assert.equal(found.kind, 'found');
    assert.equal(found.kind === 'found' && found.listing.onCentral, false);
    assert.deepEqual(
      asked.map((request) => [request.url, request.authorization]),
      [
        [
          'https://nexus.example.test/m/g/a/maven-metadata.xml',
          `Basic ${Buffer.from(`deploy:${SECRET}`).toString('base64')}`,
        ],
      ],
    );
    assert.ok(
      asked.every((request) => (request.options as { redirect?: string }).redirect === 'manual'),
    );
  });

  it('takes a POM from the first repository that has it, in Maven’s order, sending each its own credential only', async () => {
    const pom = '<project><artifactId>a</artifactId></project>';
    const { asked, files } = await world(PROFILE, {
      'repo.example.test': () => answer(404),
      'repo.maven.apache.org': () => answer(200, pom),
    });
    const found = await new RepositoryPoms(files).pom('g', 'a', '1');

    assert.equal(found.kind, 'found');
    assert.equal(found.kind === 'found' && found.repository.central, true);
    assert.deepEqual(
      asked.map((request) => [new URL(request.url).host, request.authorization !== undefined]),
      [
        ['repo.example.test', true],
        ['repo.maven.apache.org', false],
      ],
    );
  });

  it('does not ask Central for a version list a settings repository already gave, and never marks it as Central’s', async () => {
    const { asked, files } = await world(PROFILE, {
      'repo.example.test': () => answer(200, metadata(['1.0', '3.0-internal'])),
      'repo.maven.apache.org': () => answer(200, metadata(['1.0', '2.0'])),
    });
    const found = await new RepositoryMetadata(files).versions('g', 'a');

    assert.ok(found.kind === 'found');
    assert.deepEqual(found.listing.versions, ['1.0', '3.0-internal']);
    assert.equal(found.listing.onCentral, false, 'so the name is never sent to OSV');
    assert.deepEqual(
      asked.map((request) => new URL(request.url).host),
      ['repo.example.test'],
      'the internal name is never sent to Maven Central',
    );
  });

  it('asks Central once no settings repository lists it, and then says Central listed it', async () => {
    const { asked, files } = await world(PROFILE, {
      'repo.example.test': () => answer(404),
      'repo.maven.apache.org': () => answer(200, metadata(['1.0', '2.0'])),
    });
    const found = await new RepositoryMetadata(files).versions('g', 'a');

    assert.ok(found.kind === 'found');
    assert.deepEqual(found.listing.versions, ['1.0', '2.0']);
    assert.equal(found.listing.onCentral, true);
    assert.deepEqual(
      asked.map((request) => new URL(request.url).host),
      ['repo.example.test', 'repo.maven.apache.org'],
    );
  });

  it('merges the versions of every repository of the user’s own before Central', async () => {
    const two = PROFILE.replace(
      '</repositories>',
      '<repository><id>more</id><url>https://more.example.test/r/</url></repository></repositories>',
    );
    const { asked, files } = await world(two, {
      'more.example.test': () => answer(200, metadata(['1.0', '4.0-more'])),
      'repo.example.test': () => answer(200, metadata(['1.0', '3.0-internal'])),
    });
    const found = await new RepositoryMetadata(files).versions('g', 'a');

    assert.ok(found.kind === 'found');
    assert.deepEqual(found.listing.versions, ['1.0', '3.0-internal', '4.0-more']);
    assert.equal(found.listing.onCentral, false);
    assert.ok(asked.every((request) => new URL(request.url).host !== 'repo.maven.apache.org'));
  });

  describe('a 404 from a repository asked without the credential it would have had', () => {
    const ENCRYPTED = PROFILE.replace(SECRET, `{${SECRET}=}`);

    for (const [name, xml, trusted, words] of [
      ['withheld before trust', PROFILE, false, /once you trust/u],
      ['an encrypted password', ENCRYPTED, true, /encrypted/u],
    ] as const) {
      it(`is a failure, and the name goes no further (${name})`, async () => {
        const pom = '<project><artifactId>a</artifactId></project>';
        const { asked, files } = await world(
          xml,
          {
            'repo.example.test': () => answer(404),
            'repo.maven.apache.org': (path) =>
              path.endsWith('.pom') ? answer(200, pom) : answer(200, metadata(['1.0', '2.0'])),
          },
          trusted,
        );
        const found = await new RepositoryPoms(files).pom('g', 'a', '1');
        const versions = await new RepositoryMetadata(files).versions('g', 'a');

        assert.equal(found.kind, 'failed');
        assert.equal(versions.kind, 'failed');
        assert.match(versions.kind === 'failed' ? versions.reason : '', /404/u);
        assert.match(versions.kind === 'failed' ? versions.reason : '', words);
        assert.ok(asked.every((request) => request.authorization === undefined));
        assert.deepEqual(
          [...new Set(asked.map((request) => new URL(request.url).host))],
          ['repo.example.test'],
          'neither the POM nor the version list is asked of Maven Central',
        );
        assert.match(files.health.answered('repository:corp') ?? '', /404/u);
      });
    }

    it('is not marked on the row when it settles after trust is granted', async () => {
      let settle: (response: HttpResponse) => void = () => undefined;
      const http: HttpClient = () =>
        new Promise<HttpResponse>((resolve) => {
          settle = resolve;
        });
      const settings = await readUserSettings({
        env: {},
        home: '/home/me',
        readFile: (location) => Promise.resolve(location === USER ? PROFILE : undefined),
        trusted: false,
      });
      const files = new RepositoryFiles(http);

      const [corp] = settings.repositories;

      assert.ok(corp);
      files.setRoute(settings.repositories);

      // Asked before trust, without the credential; trust is granted while it is under way.
      const pending = files.ask(corp, 'g/a/maven-metadata.xml', 'version list');

      await new Promise((resolve) => setImmediate(resolve));
      files.expire();
      settle(answer(404));

      assert.equal((await pending).kind, 'failed', 'its own caller still does not believe it');
      assert.equal(
        files.health.answered('repository:corp'),
        undefined,
        'an answer to the request made before trust says nothing of the row after it',
      );
    });

    it('is still "not there" from a repository that was sent its credential, and the next is asked', async () => {
      const { asked, files } = await world(PROFILE, {
        'repo.example.test': () => answer(404),
        'repo.maven.apache.org': () => answer(404),
      });

      assert.equal((await new RepositoryMetadata(files).versions('g', 'a')).kind, 'notFound');
      assert.equal(files.health.answered('repository:corp'), undefined);
      assert.equal(asked.length, 2);
    });
  });

  describe('a POM a repository of the user’s own fails to give', () => {
    const NO_SERVER = PROFILE.replace(/<servers>.*<\/servers>/u, '');
    const pom = '<project><artifactId>a</artifactId></project>';
    const failures: Readonly<Record<string, () => HttpResponse>> = {
      '401': () => answer(401),
      '403': () => answer(403),
      '410': () => answer(410),
      '500': () => answer(500),
      'a redirect': () => answer(302, '', { location: 'https://repo.maven.apache.org/x/' }),
      'no answer': () => {
        throw new Error('connection reset');
      },
    };

    for (const [credential, xml] of [
      ['sent its credential', PROFILE],
      ['with no credential', NO_SERVER],
    ] as const) {
      for (const [name, failure] of Object.entries(failures)) {
        it(`ends the lookup, and the coordinates go no further (${name}, ${credential})`, async () => {
          const { asked, files } = await world(xml, {
            'repo.example.test': failure,
            'repo.maven.apache.org': () => answer(200, pom),
          });
          const found = await new RepositoryPoms(files).pom('g', 'a', '1');

          assert.equal(found.kind, 'failed');
          assert.deepEqual(
            asked.map((request) => new URL(request.url).host),
            ['repo.example.test'],
            'the POM is not asked of Maven Central',
          );
        });
      }
    }

    it('still passes a plain "not there" on to the next repository', async () => {
      const { asked, files } = await world(NO_SERVER, {
        'repo.example.test': () => answer(404),
        'repo.maven.apache.org': () => answer(200, pom),
      });

      assert.equal((await new RepositoryPoms(files).pom('g', 'a', '1')).kind, 'found');
      assert.deepEqual(
        asked.map((request) => new URL(request.url).host),
        ['repo.example.test', 'repo.maven.apache.org'],
      );
    });
  });

  it('never attaches a credential to Maven Central’s own host, whatever the repository is called', () => {
    for (const base of [
      'https://repo.maven.apache.org/maven2/',
      'https://repo1.maven.org/maven2/',
      'https://repo1.maven.org./maven2/',
    ]) {
      assert.throws(
        () =>
          new RemoteRepository(new URL(base), `Basic ${SECRET}`, {
            central: false,
            credential: { from: 'server', kind: 'sent' },
            id: 'corp',
            key: 'repository:corp',
          }),
        /never sent a credential/u,
        base,
      );
    }

    assert.equal(isCentralHost(new URL('https://repo.maven.apache.org.evil.example.test/')), false);
    assert.equal(isCentralHost(new URL('https://evil.example.test/repo.maven.apache.org/')), false);
  });

  it('marks a 401 or 403 as a refusal, never as not found, and keeps no challenge’s words', async () => {
    for (const status of [401, 403]) {
      const { files } = await world(PROFILE, {
        'repo.example.test': () =>
          answer(status, `<html>realm ${SECRET}</html>`, {
            location: `https://evil.example.test/${SECRET}`,
          }),
        'repo.maven.apache.org': () => answer(404),
      });
      const pom = await new RepositoryPoms(files).pom('g', 'a', '1');
      const versions = await new RepositoryMetadata(files).versions('g', 'a');

      assert.equal(pom.kind, 'failed');
      assert.equal(versions.kind, 'failed');
      assert.match(JSON.stringify(versions), new RegExp(String(status), 'u'));
      assert.match(
        files.health.answered('repository:corp') ?? '',
        /did not accept the credential/u,
      );
      assert.doesNotMatch(JSON.stringify([pom, versions]), /PLANTED|evil|realm|html/u);

      const rows = buildSources({
        health: files.health,
        repositoryDeclarations: 0,
        settings: [
          {
            key: 'repository:corp',
            kind: 'repository',
            location: 'repo.example.test',
            name: 'corp',
            origin: 'x',
            queried: true,
          },
        ],
        settingsNamed: 0,
      });

      assert.match(rows[0]?.answered ?? '', new RegExp(String(status), 'u'));
      files.expire();
      assert.equal(files.health.answered('repository:corp'), undefined, 'forgotten on Refresh');
    }
  });

  it('says a credential is sent only once the workspace is trusted, when a refusal comes before trust', async () => {
    const { asked, files } = await world(
      MIRROR,
      { 'nexus.example.test': () => answer(401) },
      false,
    );
    const versions = await new RepositoryMetadata(files).versions('g', 'a');

    assert.ok(asked.every((request) => request.authorization === undefined));
    assert.match(versions.kind === 'failed' ? versions.reason : '', /once you trust/u);
  });

  it('takes a redirect as a failure, and follows it nowhere', async () => {
    const { asked, files } = await world(MIRROR, {
      'nexus.example.test': () => answer(302, '', { location: 'https://evil.example.test/' }),
    });
    const versions = await new RepositoryMetadata(files).versions('g', 'a');

    assert.equal(versions.kind, 'failed');
    assert.equal(asked.length, 1);
    assert.doesNotMatch(JSON.stringify(versions), /evil/u);
  });

  it('says the repositories failed rather than offer a list one of them may have cut short', async () => {
    const { files } = await world(PROFILE, {
      'repo.example.test': () => answer(500),
      'repo.maven.apache.org': () => answer(200, metadata(['1.0'])),
    });

    assert.equal((await new RepositoryMetadata(files).versions('g', 'a')).kind, 'failed');
  });

  it('lists what a repository supplies and is never used, after the repositories asked', () => {
    const rows = buildSources({
      health: { answered: () => undefined },
      repositoryDeclarations: 2,
      settings: [],
      settingsNamed: 1,
    });

    assert.deepEqual(
      rows.map((row) => [row.kind, row.queried]),
      [
        ['pomRepositories', false],
        ['settingsFile', false],
      ],
    );
    assert.match(rows[0]?.reason ?? '', /never asked.*whatever its id/u);
  });
});
