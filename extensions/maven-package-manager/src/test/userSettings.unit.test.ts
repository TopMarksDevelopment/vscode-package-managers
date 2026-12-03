import assert from 'node:assert/strict';
import path from 'node:path';
import { inspect } from 'node:util';

import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import type { MavenSettings } from '../extension/userSettings';
import { matchesMirrorOf, mirrorsCentral, readUserSettings } from '../extension/userSettings';

const SECRET = 'PLANTED-S3CR3T-hunter2';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`);
const HOME = '/home/me';
const USER = path.join(HOME, '.m2', 'settings.xml');
const GLOBAL = path.join('/opt/maven', 'conf', 'settings.xml');

function settings(body: string): string {
  return `<settings xmlns="http://maven.apache.org/SETTINGS/1.2.0">${body}</settings>`;
}

function mirror(id: string, mirrorOf: string, url: string, extra = ''): string {
  return `<mirror><id>${id}</id><mirrorOf>${mirrorOf}</mirrorOf><url>${url}</url>${extra}</mirror>`;
}

function server(id: string, password: string, username = 'deploy', extra = ''): string {
  return `<server><id>${id}</id><username>${username}</username><password>${password}</password>${extra}</server>`;
}

async function read(
  files: Record<string, string>,
  options: { env?: NodeJS.ProcessEnv; trusted?: boolean } = {},
): Promise<MavenSettings & { readonly asked: readonly string[] }> {
  const asked: string[] = [];
  const result = await readUserSettings({
    env: options.env ?? {},
    home: HOME,
    readFile: (location) => {
      asked.push(location);
      return Promise.resolve(files[location]);
    },
    trusted: options.trusted ?? true,
  });

  return { ...result, asked };
}

/** What each repository sends for a POM, as the client would send it. */
function requests(result: MavenSettings): { authorization?: string; url: string }[] {
  return result.repositories.map((repository) => {
    const { options, url } = repository.request('g/a/1/a-1.pom');
    const authorization = options.headers?.authorization;

    return authorization === undefined ? { url } : { authorization, url };
  });
}

const basic = (user: string, password: string): string =>
  `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;

describe('matchesMirrorOf', () => {
  const central = 'https://repo.maven.apache.org/maven2/';

  it("covers Central as Maven's mirrorOf does", () => {
    for (const covered of [
      '*',
      'central',
      'external:*',
      'repo1,central',
      ' central ',
      '*,!repo1',
    ]) {
      assert.equal(mirrorsCentral(covered), true, covered);
    }

    for (const not of [
      'repo1',
      '*,!central',
      '!central,*',
      'external:http:*',
      'centralish',
      '',
      '!central',
    ]) {
      assert.equal(mirrorsCentral(not), false, not);
    }
  });

  it('stops at the id itself, so a later exclusion does not undo it, as Maven does', () => {
    assert.equal(matchesMirrorOf('central,!central', 'central', central), true);
  });

  it('leaves a repository on this machine out of external:*', () => {
    assert.equal(matchesMirrorOf('external:*', 'local', 'http://localhost:8081/repo/'), false);
    assert.equal(matchesMirrorOf('external:*', 'local', 'http://127.0.0.1:8081/repo/'), false);
    assert.equal(matchesMirrorOf('external:http:*', 'plain', 'http://repo.example.test/'), true);
    assert.equal(matchesMirrorOf('external:http:*', 'safe', 'https://repo.example.test/'), false);
  });
});

describe('readUserSettings', () => {
  it('asks Central alone, with nothing sent, when there are no settings', async () => {
    const result = await read({});

    assert.equal(result.blocked, undefined);
    assert.deepEqual(requests(result), [
      { url: 'https://repo.maven.apache.org/maven2/g/a/1/a-1.pom' },
    ]);
    assert.ok(result.repositories[0]?.central);
  });

  it('reads only the user’s file and the installation’s, never a file in a workspace', async () => {
    const result = await read({}, { env: { M2_HOME: '/opt/maven' } });

    assert.deepEqual(result.asked, [USER, GLOBAL]);
  });

  it('reads the installation’s file only by an absolute path, so a repository’s own is never the user’s', async () => {
    // Started with `code .` in a repository, a relative MAVEN_HOME would name a folder inside it.
    for (const env of [
      { MAVEN_HOME: 'maven' },
      { M2_HOME: './opt/maven' },
      { MAVEN_HOME: '..' },
      { MAVEN_HOME: '' },
    ]) {
      const result = await read({}, { env, trusted: false });

      assert.deepEqual(result.asked, [USER], JSON.stringify(env));
    }

    assert.deepEqual(
      (await read({}, { env: { MAVEN_HOME: '/opt/maven' }, trusted: false })).asked,
      [USER, GLOBAL],
    );
  });

  it('asks nothing at all when the user works offline, and says so', async () => {
    const result = await read({ [USER]: settings('<offline>true</offline>') });

    assert.match(result.blocked ?? '', /offline/u);
    assert.deepEqual(result.repositories, []);
    assert.equal((await read({ [USER]: settings('<offline>false</offline>') })).blocked, undefined);
  });

  it('asks nothing when a settings file cannot be read, rather than guessing Central is allowed', async () => {
    for (const text of [
      '<settings><mirrors>',
      '<!DOCTYPE s [<!ENTITY a "*">]><settings></settings>',
      '<!DOCTYPE s SYSTEM "file:///etc/passwd"><settings></settings>',
      '<project></project>',
      settings(`<mirrors>${mirror('m', '*', 'https://a.example.test/').repeat(201)}</mirrors>`),
      settings(`<servers>${server('s', 'x'.repeat(1001))}</servers>`),
      `${'<a>'.repeat(150)}${'</a>'.repeat(150)}`,
      'x'.repeat(2_200_000),
    ]) {
      const result = await read({ [USER]: text });

      assert.match(result.blocked ?? '', /could not be read/u, text.slice(0, 40));
      assert.deepEqual(result.repositories, []);
    }
  });

  it('asks the mirror Maven would choose for Central in its place, and Central not at all', async () => {
    const result = await read({
      [USER]: settings(
        `<mirrors>${mirror('all', '*', 'https://all.example.test/m')}${mirror('exact', 'central', 'https://exact.example.test/m/')}</mirrors>`,
      ),
    });

    // Seen with Maven 3.9.11: an exact `central` wins over a `*` listed before it.
    assert.deepEqual(requests(result), [{ url: 'https://exact.example.test/m/g/a/1/a-1.pom' }]);
    assert.equal(result.repositories[0]?.central, false);
    assert.equal(result.sources[0]?.name, 'exact');
    assert.equal(result.sources[0]?.location, 'exact.example.test');
    assert.match(
      result.sources[0]?.origin ?? '',
      /Mirror of central, in your ~\/.m2\/settings.xml/u,
    );
  });

  it('puts the user’s mirror before the installation’s', async () => {
    const result = await read(
      {
        [USER]: settings(`<mirrors>${mirror('user', '*', 'https://user.example.test/')}</mirrors>`),
        [GLOBAL]: settings(
          `<mirrors>${mirror('global', '*', 'https://global.example.test/')}</mirrors>`,
        ),
      },
      { env: { MAVEN_HOME: '/opt/maven' } },
    );

    assert.equal(result.repositories[0]?.host, 'user.example.test');
  });

  it('asks a settings repository before Central, and one mirror once for all it stands in for', async () => {
    const profiles = `<profiles><profile><id>corp</id><repositories>
      <repository><id>corp-releases</id><url>https://repo.example.test/releases/</url></repository>
      <repository><id>corp-off</id><url>https://repo.example.test/off/</url><releases><enabled>false</enabled></releases></repository>
    </repositories></profile>
    <profile><id>other</id><activation><property><name>ci</name></property></activation><repositories>
      <repository><id>ci-only</id><url>https://ci.example.test/</url></repository>
    </repositories></profile></profiles><activeProfiles><activeProfile>corp</activeProfile></activeProfiles>`;
    const plain = await read({ [USER]: settings(profiles) });

    assert.deepEqual(
      requests(plain).map((request) => request.url),
      [
        'https://repo.example.test/releases/g/a/1/a-1.pom',
        'https://repo.maven.apache.org/maven2/g/a/1/a-1.pom',
      ],
    );
    assert.ok(plain.sources.some((row) => row.name === 'ci-only' && !row.queried));
    assert.ok(plain.sources.some((row) => row.name === 'corp-off' && !row.queried));

    const mirrored = await read({
      [USER]: settings(
        `${profiles}<mirrors>${mirror('all', '*', 'https://nexus.example.test/')}</mirrors>`,
      ),
    });

    assert.deepEqual(
      requests(mirrored).map((request) => request.url),
      ['https://nexus.example.test/g/a/1/a-1.pom'],
    );
    assert.match(
      mirrored.sources.find((row) => row.name === 'all')?.origin ?? '',
      /Mirror of corp-releases, central/u,
    );
  });

  describe('a settings repository with the id of another (seen with Maven 3.9.11)', () => {
    const active = (profiles: string, ids: readonly string[]): string =>
      settings(
        `<profiles>${profiles}</profiles><activeProfiles>${ids
          .map((id) => `<activeProfile>${id}</activeProfile>`)
          .join('')}</activeProfiles>`,
      );
    const profile = (id: string, repositories: string): string =>
      `<profile><id>${id}</id><repositories>${repositories}</repositories></profile>`;
    const repository = (id: string, url: string, extra = ''): string =>
      `<repository><id>${id}</id><url>${url}</url>${extra}</repository>`;

    it('replaces Maven Central when its id is central, so Central is not asked at all', async () => {
      const result = await read({
        [USER]: active(
          profile('corp', repository('central', 'https://repo.example.test/central/')),
          ['corp'],
        ),
      });

      assert.deepEqual(
        requests(result).map((request) => request.url),
        ['https://repo.example.test/central/g/a/1/a-1.pom'],
      );
      assert.equal(result.repositories[0]?.central, false, 'it is not Maven Central itself');
      assert.equal(
        result.sources.some((row) => row.kind === 'central'),
        false,
      );
      assert.match(
        result.sources.find((row) => row.name === 'central')?.origin ?? '',
        /in place of Maven Central/u,
      );
    });

    it('sends it the credential of the server called central, once trusted, and Central nothing', async () => {
      const xml = active(
        profile('corp', repository('central', 'https://repo.example.test/central/')),
        ['corp'],
      ).replace('</settings>', `<servers>${server('central', SECRET)}</servers></settings>`);

      assert.deepEqual(requests(await read({ [USER]: xml })), [
        {
          authorization: basic('deploy', SECRET),
          url: 'https://repo.example.test/central/g/a/1/a-1.pom',
        },
      ]);
      assert.deepEqual(requests(await read({ [USER]: xml }, { trusted: false })), [
        { url: 'https://repo.example.test/central/g/a/1/a-1.pom' },
      ]);
    });

    it('asks nothing when the repository that replaces Central serves no releases, as Maven', async () => {
      const result = await read({
        [USER]: active(
          profile(
            'corp',
            repository(
              'central',
              'https://repo.example.test/central/',
              '<releases><enabled>false</enabled></releases>',
            ),
          ),
          ['corp'],
        ),
      });

      assert.deepEqual(result.repositories, []);
      assert.match(result.blocked ?? '', /No repository is asked/u);
      assert.ok(result.sources.some((row) => row.name === 'central' && !row.queried));
    });

    it('does not replace Central from a profile that is not active', async () => {
      const result = await read({
        [USER]: active(
          profile('corp', repository('central', 'https://repo.example.test/central/')),
          [],
        ),
      });

      assert.deepEqual(
        result.repositories.map((entry) => entry.central),
        [true],
      );
    });

    it('keeps one repository for each id: the profile declared later wins, in the first one’s place', async () => {
      // Maven 3.9.11 asked b's corp, whichever order the profiles were listed as active in.
      const profiles =
        profile('a', repository('corp', 'https://a.example.test/')) +
        profile(
          'b',
          repository('corp', 'https://b.example.test/') +
            repository('other', 'https://other.example.test/'),
        );

      for (const order of [
        ['a', 'b'],
        ['b', 'a'],
      ]) {
        const result = await read({ [USER]: active(profiles, order) });

        assert.deepEqual(
          requests(result).map((request) => new URL(request.url).host),
          ['b.example.test', 'other.example.test', 'repo.maven.apache.org'],
        );
        assert.match(
          result.sources.find((row) => row.location === 'a.example.test')?.reason ?? '',
          /same id/u,
        );
      }
    });
  });

  it('turns a settings profile on by default only when no profile is listed as active', async () => {
    const profile = (id: string, extra: string): string =>
      `<profile><id>${id}</id>${extra}<repositories><repository><id>${id}-repo</id><url>https://${id}.example.test/</url></repository></repositories></profile>`;
    const byDefault = profile(
      'default',
      '<activation><activeByDefault>true</activeByDefault></activation>',
    );

    assert.equal(
      (await read({ [USER]: settings(`<profiles>${byDefault}</profiles>`) })).repositories.length,
      2,
    );
    assert.equal(
      (
        await read({
          [USER]: settings(
            `<profiles>${byDefault}${profile('named', '')}</profiles><activeProfiles><activeProfile>named</activeProfile></activeProfiles>`,
          ),
        })
      ).repositories
        .map((repository) => repository.id)
        .join(),
      'named-repo,central',
    );
  });

  it('never asks an address that is plain http to another machine, uses ${…}, has a query, or is no URL', async () => {
    const result = await read({
      [USER]: settings(
        `<mirrors>${[
          mirror('plain', 'a', 'http://repo.example.test/'),
          mirror('prop', 'b', '${evil.url}'),
          mirror('query', 'c', 'https://repo.example.test/?x=1'),
          mirror('ftp', 'd', 'ftp://repo.example.test/'),
          mirror('junk', 'e', 'not a url'),
          mirror('blocked', 'central', 'https://repo.example.test/', '<blocked>true</blocked>'),
        ].join('')}</mirrors><profiles><profile><id>p</id><repositories>${['a', 'b', 'c', 'd', 'e']
          .map(
            (id) =>
              `<repository><id>${id}</id><url>https://x.example.test/${id}</url></repository>`,
          )
          .join(
            '',
          )}</repositories></profile></profiles><activeProfiles><activeProfile>p</activeProfile></activeProfiles>`,
      ),
    });

    assert.deepEqual(result.repositories, []);
    assert.equal(result.sources.filter((row) => row.queried).length, 0);
    assert.equal(result.sources.length, 6);
    assert.ok(result.sources.every((row) => row.reason !== undefined));
  });

  it('allows plain http to this machine', async () => {
    const result = await read({
      [USER]: settings(`<mirrors>${mirror('local', '*', 'http://127.0.0.1:8081/repo')}</mirrors>`),
    });

    assert.deepEqual(requests(result), [{ url: 'http://127.0.0.1:8081/repo/g/a/1/a-1.pom' }]);
  });

  describe('credentials (M4)', () => {
    const mirrored = (servers: string, url = 'https://nexus.example.test/m/'): string =>
      settings(`<mirrors>${mirror('corp', '*', url)}</mirrors><servers>${servers}</servers>`);

    it('sends a plain password, by the mirror’s own id, to the mirror only', async () => {
      const result = await read({ [USER]: mirrored(server('corp', SECRET)) });

      assert.deepEqual(requests(result), [
        {
          authorization: basic('deploy', SECRET),
          url: 'https://nexus.example.test/m/g/a/1/a-1.pom',
        },
      ]);
      assert.match(result.sources[0]?.credential ?? '', /server corp/u);
      assertNoLeak(LEAK, {
        json: JSON.stringify(result),
        printed: inspect(result, { depth: 10, showHidden: true }),
      });
    });

    it('reads ${env.NAME} from the user’s environment, and only in a trusted workspace', async () => {
      const text = mirrored(server('corp', '${env.PLANTED_PW}', '${env.PLANTED_USER}'));
      const env = { PLANTED_PW: SECRET, PLANTED_USER: 'deploy' };
      const trusted = await read({ [USER]: text }, { env });

      assert.equal(requests(trusted)[0]?.authorization, basic('deploy', SECRET));

      const untrusted = await read({ [USER]: text }, { env, trusted: false });

      assert.equal(requests(untrusted)[0]?.authorization, undefined);
      assert.match(untrusted.sources[0]?.credential ?? '', /once you trust/u);

      const unset = await read({ [USER]: text }, { env: {} });

      assert.equal(requests(unset)[0]?.authorization, undefined);
      assert.match(unset.sources[0]?.credential ?? '', /PLANTED_PW.*not set/u);
    });

    it('never decrypts an encrypted password, and names the environment instead', async () => {
      for (const password of [`{${SECRET}=}`, `comment {${SECRET}=} more`]) {
        const result = await read({ [USER]: mirrored(server('corp', password)) });

        assert.equal(requests(result)[0]?.authorization, undefined);
        assert.match(result.sources[0]?.credential ?? '', /encrypted.*\$\{env\.NAME\}/u);
        assertNoLeak(LEAK, { json: JSON.stringify(result) });
      }
    });

    it('never uses a ${…} other than the environment, which .mvn/maven.config could set', async () => {
      const result = await read({ [USER]: mirrored(server('corp', '${pw}')) });

      assert.equal(requests(result)[0]?.authorization, undefined);
      assert.match(result.sources[0]?.credential ?? '', /maven\.config/u);
    });

    it('sends the user name and password in the mirror’s own address, before a server’s (as Maven does), and never in the address', async () => {
      const result = await read({
        [USER]: mirrored(server('corp', 'other'), `https://deploy:${SECRET}@nexus.example.test/m/`),
      });

      assert.deepEqual(requests(result), [
        {
          authorization: basic('deploy', SECRET),
          url: 'https://nexus.example.test/m/g/a/1/a-1.pom',
        },
      ]);
      assertNoLeak(LEAK, {
        json: JSON.stringify(result),
        printed: inspect(result, { depth: 10, showHidden: true }),
      });
    });

    it('sends nothing a server of another id holds, and nothing over http to another machine', async () => {
      const other = await read({ [USER]: mirrored(server('someone-else', SECRET)) });

      assert.equal(requests(other)[0]?.authorization, undefined);

      const plain = await read({
        [USER]: mirrored(server('corp', SECRET), `http://deploy:${SECRET}@nexus.example.test/`),
      });

      assert.deepEqual(plain.repositories, []);
      assertNoLeak(LEAK, { json: JSON.stringify(plain) });
    });

    it('never attaches the credential to an address that leaves the repository', async () => {
      const result = await read({ [USER]: mirrored(server('corp', SECRET)) });
      const [repository] = result.repositories;

      assert.ok(repository);

      for (const escape of [
        '//evil.example.test/x',
        'https://evil.example.test/x',
        '../../outside',
        '/elsewhere',
      ]) {
        assert.throws(() => repository.request(escape), /leaves/u, escape);
      }
    });

    it('never sends a server called central to Maven Central itself, trusted or not', async () => {
      // Artifactory's generated settings hold a `<server>` of this id and no mirror. Maven sends a
      // server's credential only after a 401, which Central never answers, so it never goes there.
      for (const trusted of [true, false]) {
        const result = await read(
          { [USER]: settings(`<servers>${server('central', SECRET)}</servers>`) },
          { trusted },
        );

        assert.deepEqual(requests(result), [
          { url: 'https://repo.maven.apache.org/maven2/g/a/1/a-1.pom' },
        ]);
        assert.deepEqual(result.repositories[0]?.credential, { kind: 'none' });

        const row = result.sources.find((entry) => entry.key === 'central');

        assert.match(row?.credential ?? '', /never sent to Maven Central/u);
        assert.doesNotMatch(row?.credential ?? '', /is sent to it|once you trust/u);
        assertNoLeak(LEAK, {
          json: JSON.stringify(result),
          printed: inspect(result, { depth: 10, showHidden: true }),
        });
      }
    });

    it('never sends a credential to Maven Central’s own host, whatever its id or kind', async () => {
      const repository = (id: string, url: string): string =>
        `<profiles><profile><id>p</id><repositories><repository><id>${id}</id><url>${url}</url></repository></repositories></profile></profiles><activeProfiles><activeProfile>p</activeProfile></activeProfiles>`;

      for (const body of [
        `<servers>${server('central', SECRET)}</servers>${repository('central', 'https://repo1.maven.org/maven2')}`,
        `<servers>${server('corp', SECRET)}</servers>${repository('corp', 'https://REPO.maven.apache.org.:443/maven2/')}`,
        `<servers>${server('corp', SECRET)}</servers><mirrors>${mirror('corp', 'central', 'https://repo.maven.apache.org/maven2/')}</mirrors>`,
        `<mirrors>${mirror('corp', 'central', `https://deploy:${SECRET}@repo1.maven.org/maven2/`)}</mirrors>`,
      ]) {
        for (const trusted of [true, false]) {
          const result = await read({ [USER]: settings(body) }, { trusted });
          const [first] = result.repositories;

          assert.ok(first, body);
          assert.equal(requests(result)[0]?.authorization, undefined, body);
          assert.deepEqual(first.credential, { kind: 'none' }, 'and so its 404 is believed');
          assert.match(
            result.sources.find((row) => row.key === first.key)?.credential ?? '',
            /never sent to Maven Central/u,
          );
          assertNoLeak(LEAK, {
            json: JSON.stringify(result),
            printed: inspect(result, { depth: 10, showHidden: true }),
          });
        }
      }
    });

    it('withholds every credential before trust, and reads no environment for it', async () => {
      const env = new Proxy(
        {},
        {
          // Where the installation is may be read; nothing a credential could come from may.
          get: (_target, key) => {
            if (key === 'MAVEN_HOME' || key === 'M2_HOME') {
              return undefined;
            }

            throw new Error(`the environment was read before trust: ${String(key)}`);
          },
        },
      );
      const result = await readUserSettings({
        env: env as NodeJS.ProcessEnv,
        home: HOME,
        readFile: (location) =>
          Promise.resolve(
            location === USER ? mirrored(server('corp', '${env.PLANTED_PW}')) : undefined,
          ),
        trusted: false,
      });

      assert.equal(requests(result)[0]?.authorization, undefined);
    });
  });
});
