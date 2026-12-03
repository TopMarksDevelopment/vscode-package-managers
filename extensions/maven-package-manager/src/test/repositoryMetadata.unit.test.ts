import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { MAX_VERSIONS, readMetadata } from '../extension/repositoryMetadata';
import { artifactPath, CENTRAL_URL } from '../extension/repositoryPoms';
import { centralMetadata } from './support/central';
import { compareVersions } from '../extension/versions';

const CAPTURES = path.join(__dirname, 'fixtures', 'maven', 'central-metadata');
const capture = (name: string): string => readFileSync(path.join(CAPTURES, name), 'utf8');

function metadata(
  group: string,
  artifact: string,
  versions: readonly string[],
  extra = '',
): string {
  return `<?xml version="1.0" encoding="UTF-8"?><metadata><groupId>${group}</groupId><artifactId>${artifact}</artifactId><versioning>${extra}<versions>${versions
    .map((version) => `<version>${version}</version>`)
    .join('')}</versions></versioning></metadata>`;
}

function answer(status: number, text: string, extra: Partial<HttpResponse> = {}): HttpResponse {
  return {
    json: () => Promise.reject(new Error('not JSON')),
    status,
    text: () => Promise.resolve(text),
    ...extra,
  };
}

function centralMetadataUrl(groupId: string, artifactId: string): string | undefined {
  const path = artifactPath(groupId, artifactId);

  return path === undefined ? undefined : `${CENTRAL_URL}${path}`;
}

describe('centralMetadataUrl', () => {
  it('is the file Maven reads, on the fixed host', () => {
    assert.equal(
      centralMetadataUrl('org.apache.commons', 'commons-lang3'),
      'https://repo.maven.apache.org/maven2/org/apache/commons/commons-lang3/maven-metadata.xml',
    );
  });

  it('is nothing for coordinates that are not plain', () => {
    for (const [group, artifact] of [
      ['..', 'x'],
      ['a/../b', 'x'],
      ['a.b', '../x'],
      ['a.b', 'x/y'],
      ['a.b', 'x?y=1'],
      ['a.b', 'x#y'],
      ['a.b', 'x:y'],
      ['a.b', ''],
      ['', 'x'],
      ['${env.SECRET}', 'x'],
      ['a.b', '${env.SECRET}'],
      ['evil.example/path', 'x'],
      ['a.b', 'x%2e%2e'],
      ['a.b', 'x\r\nHost: evil.example'],
      ['a'.repeat(201), 'x'],
      ['a.b', 'x'.repeat(201)],
    ] as const) {
      assert.equal(centralMetadataUrl(group, artifact), undefined, `${group} ${artifact}`);
    }
  });
});

describe('readMetadata', () => {
  it('reads the captured answer for commons-lang3: every version, in Maven’s order, and latest', () => {
    const read = readMetadata(capture('commons-lang3.body'), 'org.apache.commons', 'commons-lang3');

    assert.ok(read.ok);
    assert.equal(read.listing.versions[0], '3.0');
    assert.equal(read.listing.versions.at(-1), '3.22.0');
    assert.equal(read.listing.latest, '3.22.0');
    assert.equal(read.listing.release, '3.22.0');
    assert.equal(read.listing.ignored, 0);
  });

  it('reads the captured answer for guava: published order is not Maven’s, so it is sorted', () => {
    const read = readMetadata(capture('guava.body'), 'com.google.guava', 'guava');

    assert.ok(read.ok);
    const { versions } = read.listing;

    for (let index = 1; index < versions.length; index++) {
      assert.ok(compareVersions(versions[index - 1] ?? '', versions[index] ?? '') <= 0);
    }

    assert.ok(versions.includes('33.8.0-jre'));
    assert.ok(versions.includes('33.8.0-android'));
    assert.ok(versions.includes('r03'));
    assert.equal(read.listing.latest, '33.8.0-jre');
    assert.equal(new Set(versions).size, versions.length);
  });

  it('refuses the captured 404 page: HTML is not metadata', () => {
    const read = readMetadata(capture('not-there.body'), 'org.example', 'nothing-here-at-all');

    assert.equal(read.ok, false);
  });

  it('refuses another artifact’s metadata', () => {
    const read = readMetadata(metadata('org.evil', 'other', ['1.0']), 'org.apache.commons', 'x');

    assert.equal(read.ok, false);
    assert.match(read.ok ? '' : read.reason, /another artifact/u);
  });

  describe('hostile answers', () => {
    it('refuses text that is not XML, is cut short or has another root', () => {
      for (const text of [
        '',
        'not xml',
        '<metadata><groupId>a</groupId>',
        '<project><groupId>a</groupId></project>',
        '<metadata/><metadata/>',
      ]) {
        assert.equal(readMetadata(text, 'a', 'b').ok, false, text);
      }
    });

    it('refuses a document type declaration, so no entity is ever expanded', () => {
      const laughs =
        '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><metadata><groupId>a</groupId><artifactId>b</artifactId><versioning><versions><version>&lol2;</version></versions></versioning></metadata>';
      const external =
        '<?xml version="1.0"?><!DOCTYPE m [<!ENTITY x SYSTEM "file:///etc/passwd">]><metadata><groupId>a</groupId><artifactId>b</artifactId><versioning><versions><version>&x;</version></versions></versioning></metadata>';

      for (const text of [laughs, external]) {
        const read = readMetadata(text, 'a', 'b');

        assert.equal(read.ok, false);
        assert.doesNotMatch(read.ok ? '' : read.reason, /passwd|lol/u);
      }
    });

    it('refuses more versions than are read, never a list cut short', () => {
      const many = Array.from({ length: MAX_VERSIONS + 1 }, (_, index) => `1.${String(index)}`);
      const read = readMetadata(metadata('a', 'b', many), 'a', 'b');

      assert.equal(read.ok, false);
      assert.match(read.ok ? '' : read.reason, /more than/u);
    });

    it('reads the most versions that are allowed, in a time that is bounded', () => {
      const many = Array.from({ length: MAX_VERSIONS }, (_, index) => `1.${String(index)}`);
      const started = Date.now();
      const read = readMetadata(metadata('a', 'b', many), 'a', 'b');

      assert.ok(read.ok);
      assert.equal(read.listing.versions.length, MAX_VERSIONS);
      assert.ok(Date.now() - started < 5000, 'read in under five seconds');
    });

    it('refuses a document larger than 2 MB', () => {
      const read = readMetadata(
        `${metadata('a', 'b', ['1.0'])}<!--${'x'.repeat(2_200_000)}-->`,
        'a',
        'b',
      );

      assert.equal(read.ok, false);
    });

    it('refuses a document nested past the limit', () => {
      const deep = `${'<x>'.repeat(300)}${'</x>'.repeat(300)}`;

      assert.equal(
        readMetadata(
          `<metadata><groupId>a</groupId><artifactId>b</artifactId>${deep}</metadata>`,
          'a',
          'b',
        ).ok,
        false,
      );
    });

    it('ignores, and counts, a version that could not be part of a request or is a snapshot', () => {
      const read = readMetadata(
        metadata('a', 'b', [
          '1.0',
          '../../etc',
          '1.0/../2.0',
          '${env.SECRET}',
          '1.0?x=1',
          '<script>alert(1)</script>'.replace(/</gu, '&lt;'),
          '1.1-SNAPSHOT',
          'v'.repeat(300),
          '',
          '2.0',
          '2.0',
        ]),
        'a',
        'b',
      );

      assert.ok(read.ok);
      assert.deepEqual(read.listing.versions, ['1.0', '2.0']);
      assert.equal(read.listing.ignored, 8);
    });

    it('does not take latest or release it does not list', () => {
      const read = readMetadata(
        metadata('a', 'b', ['1.0', '2.0'], '<latest>9.9</latest><release>../x</release>'),
        'a',
        'b',
      );

      assert.ok(read.ok);
      assert.equal(read.listing.latest, undefined);
      assert.equal(read.listing.release, undefined);
    });

    it('reads a thousand versions built to be slow to compare in a bounded time', () => {
      const slow = Array.from({ length: 1000 }, (_, index) => `${'1-'.repeat(95)}${String(index)}`);
      const started = Date.now();
      const read = readMetadata(metadata('a', 'b', slow), 'a', 'b');

      assert.ok(read.ok);
      assert.ok(Date.now() - started < 5000, 'read and sorted in under five seconds');
    });

    it('is not misled by an element named like an object’s own property', () => {
      const read = readMetadata(
        '<metadata><groupId>a</groupId><artifactId>b</artifactId><versioning><__proto__>x</__proto__><constructor/><versions><version>1.0</version></versions></versioning></metadata>',
        'a',
        'b',
      );

      assert.ok(read.ok);
      assert.deepEqual(read.listing.versions, ['1.0']);
      assert.equal(({} as { polluted?: unknown }).polluted, undefined);
    });
  });
});

describe('RepositoryMetadata, on Maven Central alone', () => {
  function client(handler: (url: string) => HttpResponse | Promise<HttpResponse>): {
    readonly asked: { options: unknown; url: string }[];
    readonly http: HttpClient;
  } {
    const asked: { options: unknown; url: string }[] = [];

    return {
      asked,
      http: (url, options) => {
        asked.push({ options, url });
        return Promise.resolve(handler(url));
      },
    };
  }

  it('asks one fixed host, with a plain GET that follows no redirect and carries nothing', async () => {
    const { asked, http } = client(() => answer(200, capture('commons-lang3.body')));
    const found = await centralMetadata(http).versions('org.apache.commons', 'commons-lang3');

    assert.equal(found.kind, 'found');
    assert.deepEqual(asked, [
      {
        options: { redirect: 'manual' },
        url: 'https://repo.maven.apache.org/maven2/org/apache/commons/commons-lang3/maven-metadata.xml',
      },
    ]);
  });

  it('says not on Maven Central for a 404, and never reads its HTML', async () => {
    const { http } = client(() => answer(404, capture('not-there.body')));

    assert.deepEqual(await centralMetadata(http).versions('org.example', 'x'), {
      kind: 'notFound',
    });
  });

  it('takes a redirect as a failure and does not follow it', async () => {
    const { asked, http } = client(() =>
      answer(302, '', { location: 'https://evil.example/maven-metadata.xml' }),
    );
    const result = await centralMetadata(http).versions('a', 'b');

    assert.equal(result.kind, 'failed');
    assert.equal(asked.length, 1);
    assert.doesNotMatch(JSON.stringify(result), /evil\.example/u);
  });

  it('names only the host when a request fails, not the coordinates or the error’s own words', async () => {
    const result = await centralMetadata(() =>
      Promise.reject(
        new Error('connect ECONNREFUSED https://user:hunter2@repo.maven.apache.org/x'),
      ),
    ).versions('a', 'b');

    assert.equal(result.kind, 'failed');
    assert.doesNotMatch(JSON.stringify(result), /hunter2|ECONNREFUSED/u);
    assert.match(JSON.stringify(result), /repo\.maven\.apache\.org/u);
  });

  it('says a 429 as it was, so the next refresh asks again', async () => {
    let calls = 0;
    const metadataClient = centralMetadata(() => {
      calls += 1;
      return Promise.resolve(
        calls === 1 ? answer(429, '') : answer(200, metadata('a', 'b', ['1.0'])),
      );
    });

    const first = await metadataClient.versions('a', 'b');

    assert.equal(first.kind, 'failed');
    assert.match(first.kind === 'failed' ? first.reason : '', /429/u);
    assert.equal((await metadataClient.versions('a', 'b')).kind, 'found');
  });

  it('keeps an answer until it is expired, and a failure not at all', async () => {
    const { asked, http } = client(() => answer(200, metadata('a', 'b', ['1.0'])));
    const metadataClient = centralMetadata(http);

    await metadataClient.versions('a', 'b');
    await metadataClient.versions('a', 'b');
    assert.equal(asked.length, 1);
    metadataClient.expire();
    await metadataClient.versions('a', 'b');
    assert.equal(asked.length, 2);
  });

  it('asks nothing for coordinates that are not plain', async () => {
    const { asked, http } = client(() => answer(200, ''));
    const result = await centralMetadata(http).versions('${env.SECRET}', 'b');

    assert.equal(result.kind, 'failed');
    assert.equal(asked.length, 0);
  });

  it('asks at most six at a time', async () => {
    let running = 0;
    let most = 0;
    const metadataClient = centralMetadata(async () => {
      running += 1;
      most = Math.max(most, running);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running -= 1;
      return answer(200, metadata('g', 'a', ['1.0']));
    });

    await Promise.all(
      Array.from({ length: 30 }, (_, index) => metadataClient.versions('g', `a${String(index)}`)),
    );
    assert.ok(most <= 6, `at most six at once, saw ${String(most)}`);
  });

  it('refuses an answer that is larger than the limit without parsing it', async () => {
    const { http } = client(() => answer(200, 'x'.repeat(2_200_000)));
    const result = await centralMetadata(http).versions('a', 'b');

    assert.equal(result.kind, 'failed');
  });
});
