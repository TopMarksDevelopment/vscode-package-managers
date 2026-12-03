import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import type { HttpClient, HttpResponse } from '../../../../src/family/extension/http';
import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { withChecks } from '../extension/installedChecks';
import { Osv } from '../extension/osv';
import type { ArtifactLookup } from '../extension/packageChecks';
import {
  auditArtifacts,
  checkArtifacts,
  MAX_LOOKUPS,
  planAudits,
  planLookups,
  pruneLookups,
} from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import type { InstalledPackage, PackageInstall } from '../shared/model';
import type { RepositoryMetadata } from '../extension/repositoryMetadata';
import { centralMetadata, centralPoms } from './support/central';
import { FakeCentral, MemoryFiles } from './support/files';

const FIXTURES = path.join(__dirname, 'fixtures', 'maven');

function install(version: string | undefined, extra: Partial<PackageInstall> = {}): PackageInstall {
  return {
    declaredAt: { label: 'pom.xml' },
    optional: false,
    origin: { kind: 'literal', summary: 'Written' },
    projectName: 'app',
    projectUri: '/ws/pom.xml',
    scope: 'compile',
    vulnerabilities: [],
    ...(version === undefined ? {} : { version }),
    ...extra,
  };
}

function artifact(id: string, ...versions: (string | undefined)[]): InstalledPackage {
  const [groupId = '', artifactId = ''] = id.split(':');

  return {
    artifactId,
    groupId,
    id,
    installs: versions.map((version) => install(version)),
    lookup: 'notAsked',
  };
}

function found(...versions: string[]): ArtifactLookup {
  return { listing: { ignored: 0, onCentral: true, versions }, status: 'found' };
}

describe('planLookups', () => {
  it('asks about each artifact that has a version to look up, once, and keeps what was found', () => {
    const lookups = new Map<string, ArtifactLookup>([['org.a:kept', found('1.0')]]);
    const ids = planLookups(
      [
        artifact('org.a:one', '1.0'),
        artifact('org.a:kept', '1.0'),
        artifact('org.a:range', '[1.0,2.0)'),
        artifact('org.a:snap', '1.0-SNAPSHOT'),
        artifact('org.a:unknown', undefined),
      ],
      [],
      lookups,
      undefined,
    );

    assert.deepEqual(ids, ['org.a:one']);
  });

  it('never asks about a project of the workspace: its name is not sent to Central', () => {
    const lookups = new Map<string, ArtifactLookup>();
    const ids = planLookups(
      [artifact('com.corp:lib', '1.2.0'), artifact('org.a:pub', '1.0')],
      [
        {
          coordinates: 'com.corp:lib:1.2.0',
          name: 'lib',
          notes: [],
          packaging: 'jar',
          relativePath: 'lib/pom.xml',
          uri: '/ws/lib/pom.xml',
        },
      ],
      lookups,
      undefined,
    );

    assert.deepEqual(ids, ['org.a:pub']);
    assert.equal(lookups.get('com.corp:lib')?.status, 'skipped');
  });

  it('asks nothing when the user’s settings say their Maven does not, and says why on each', () => {
    const lookups = new Map<string, ArtifactLookup>();
    const ids = planLookups(
      [artifact('org.a:one', '1.0')],
      [],
      lookups,
      'Maven Central is not asked: your Maven settings name a mirror for it.',
    );

    assert.deepEqual(ids, []);
    assert.deepEqual(lookups.get('org.a:one'), {
      message: 'Maven Central is not asked: your Maven settings name a mirror for it.',
      status: 'skipped',
    });
  });

  it('asks about at most MAX_LOOKUPS and names the rest as not looked up', () => {
    const lookups = new Map<string, ArtifactLookup>();
    const many = Array.from({ length: MAX_LOOKUPS + 200 }, (_, index) =>
      artifact(`org.a:a${String(index).padStart(5, '0')}`, '1.0'),
    );
    const ids = planLookups(many, [], lookups, undefined);

    assert.equal(ids.length, MAX_LOOKUPS);
    assert.equal([...lookups.values()].filter((lookup) => lookup.status === 'skipped').length, 200);
  });

  it('asks nothing for coordinates that could not be part of a request', () => {
    const lookups = new Map<string, ArtifactLookup>();
    const ids = planLookups(
      [
        artifact('../..:x', '1.0'),
        artifact('a.b:../x', '1.0'),
        artifact('${env.SECRET}:x', '1.0'),
        artifact('a.b:x?y=1', '1.0'),
      ],
      [],
      lookups,
      undefined,
    );

    assert.deepEqual(ids, []);
  });

  it('forgets artifacts no project declares any more', () => {
    const lookups = new Map<string, ArtifactLookup>([
      ['org.a:gone', found('1.0')],
      ['org.a:here', found('1.0')],
    ]);

    pruneLookups([artifact('org.a:here', '1.0')], lookups);
    assert.deepEqual([...lookups.keys()], ['org.a:here']);
  });
});

describe('checkArtifacts', () => {
  function run(
    answers: Record<string, Awaited<ReturnType<RepositoryMetadata['versions']>>>,
    options: { current?: () => boolean; signal?: AbortSignal } = {},
  ) {
    const lookups = new Map<string, ArtifactLookup>();
    const asked: string[] = [];

    return {
      asked,
      lookups,
      run: {
        isCurrent: options.current ?? (() => true),
        lookups,
        onProgress: () => undefined,
        signal: options.signal ?? new AbortController().signal,
        versions: (groupId: string, artifactId: string) => {
          asked.push(`${groupId}:${artifactId}`);
          return Promise.resolve(
            answers[`${groupId}:${artifactId}`] ?? { kind: 'failed' as const, reason: 'no answer' },
          );
        },
      },
    };
  }

  it('records what was found, what is not on Central and what failed, each against its artifact', async () => {
    const world = run({
      'a.b:found': { kind: 'found', listing: { ignored: 0, onCentral: true, versions: ['1.0'] } },
      'a.b:failed': { kind: 'failed', reason: 'Maven Central answered 429.' },
      'a.b:missing': { kind: 'notFound' },
    });

    await checkArtifacts(world.run, ['a.b:found', 'a.b:failed', 'a.b:missing']);
    assert.equal(world.lookups.get('a.b:found')?.status, 'found');
    assert.deepEqual(world.lookups.get('a.b:failed'), {
      message: 'Maven Central answered 429.',
      status: 'failed',
    });
    assert.deepEqual(world.lookups.get('a.b:missing'), { status: 'notFound' });
  });

  it('records nothing once a newer refresh has superseded it', async () => {
    const world = run(
      { 'a.b:x': { kind: 'found', listing: { ignored: 0, onCentral: true, versions: ['1.0'] } } },
      { current: () => false },
    );

    await checkArtifacts(world.run, ['a.b:x']);
    assert.equal(world.lookups.size, 0);
  });

  it('leaves no lookup reading as pending when it is aborted', async () => {
    const controller = new AbortController();
    const world = run({}, { signal: controller.signal });

    controller.abort();
    await assert.rejects(checkArtifacts(world.run, ['a.b:x', 'a.b:y']));
    assert.deepEqual(
      [...world.lookups.values()].filter((lookup) => lookup.status === 'pending'),
      [],
    );
    assert.deepEqual(world.asked, []);
  });
});

describe('planAudits', () => {
  const lookups = new Map<string, ArtifactLookup>([
    ['org.a:public', found('1.0', '2.0')],
    ['org.a:missing', { status: 'notFound' }],
    ['org.a:skipped', { message: 'blocked', status: 'skipped' }],
    ['org.a:failed', { message: 'Maven Central answered 429.', status: 'failed' }],
  ]);
  const packages = [
    artifact('org.a:public', '1.0', '2.0', '1.0', '[1,2)', '3.0-SNAPSHOT', undefined),
    artifact('org.a:missing', '1.0'),
    artifact('org.a:skipped', '1.0'),
    artifact('org.a:failed', '1.0'),
    artifact('org.a:never', '1.0'),
  ];

  it('asks about each version in use of each artifact Central lists, and no other', () => {
    assert.deepEqual(planAudits(packages, lookups, new Map(), true), [
      { name: 'org.a:public', version: '1.0' },
      { name: 'org.a:public', version: '2.0' },
    ]);
  });

  it('asks nothing in a workspace that is not trusted', () => {
    assert.deepEqual(planAudits(packages, lookups, new Map(), false), []);
  });

  it('asks nothing about an artifact only a mirror or a private repository lists (decision 13)', () => {
    const mirrored = new Map<string, ArtifactLookup>([
      [
        'org.a:public',
        { listing: { ignored: 0, onCentral: false, versions: ['1.0'] }, status: 'found' },
      ],
    ]);

    assert.deepEqual(planAudits(packages, mirrored, new Map(), true), []);

    const entry = withChecks(
      [artifact('org.a:public', '1.0')],
      mirrored,
      new Map(),
      false,
      true,
      'corp (nexus.example.test)',
    )[0];

    assert.match(
      entry?.installs[0]?.vulnerabilityGap ?? '',
      /found on corp \(nexus\.example\.test\), not on Maven Central itself, so it is not sent/u,
    );
  });

  it('does not ask again what was checked, and does ask again what failed', () => {
    const audits = new Map<string, AuditResult>([
      [auditKey('org.a:public', '1.0'), { findings: [], status: 'checked', unreadable: [] }],
      [auditKey('org.a:public', '2.0'), { message: 'x', status: 'failed' }],
    ]);

    assert.deepEqual(planAudits(packages, lookups, audits, true), [
      { name: 'org.a:public', version: '2.0' },
    ]);
  });
});

describe('auditArtifacts against the captured answers', () => {
  const captured = (name: string): unknown =>
    JSON.parse(readFileSync(path.join(FIXTURES, 'osv', name), 'utf8')) as unknown;

  it('finds the captured advisory for commons-lang3 3.12.0 and none for 3.18.0', async () => {
    const http: HttpClient = (url, options) => {
      const reply = (body: unknown, status = 200): Promise<HttpResponse> =>
        Promise.resolve({ json: () => Promise.resolve(body), status });

      if (url.endsWith('/v1/querybatch')) {
        const queries = (JSON.parse(options?.body ?? '{}') as { queries: { version: string }[] })
          .queries;

        return reply({
          results: queries.map((query) =>
            query.version === '3.12.0' ? { vulns: [{ id: 'GHSA-j288-q9x7-2f5v' }] } : {},
          ),
        });
      }

      return url.endsWith('GHSA-j288-q9x7-2f5v')
        ? reply(captured('vuln-GHSA-j288-q9x7-2f5v.json'))
        : reply({}, 404);
    };
    const osv = new Osv(http);
    const audits = new Map<string, AuditResult>();

    await auditArtifacts(
      {
        advisory: (id, signal) => osv.advisory(id, signal),
        audits,
        isCurrent: () => true,
        onProgress: () => undefined,
        query: (batch, signal) => osv.query(batch, signal),
        signal: new AbortController().signal,
      },
      [
        { name: 'org.apache.commons:commons-lang3', version: '3.12.0' },
        { name: 'org.apache.commons:commons-lang3', version: '3.18.0' },
      ],
    );

    const old = audits.get(auditKey('org.apache.commons:commons-lang3', '3.12.0'));
    const fixed = audits.get(auditKey('org.apache.commons:commons-lang3', '3.18.0'));

    assert.equal(old?.status, 'checked');
    assert.equal(
      old?.status === 'checked' ? old.findings[0]?.id : undefined,
      'GHSA-j288-q9x7-2f5v',
    );
    assert.deepEqual(fixed, { findings: [], status: 'checked', unreadable: [] });
  });
});

describe('withChecks', () => {
  const lookups = new Map<string, ArtifactLookup>([
    ['org.a:lib', found('1.0', '1.1', '2.0-beta1')],
    ['org.a:missing', { status: 'notFound' }],
    ['org.a:skipped', { message: 'It is a project of this workspace.', status: 'skipped' }],
    ['org.a:failed', { message: 'Maven Central answered 429.', status: 'failed' }],
  ]);
  const audits = new Map<string, AuditResult>([
    [
      auditKey('org.a:lib', '1.0'),
      {
        findings: [{ aliases: [], id: 'GHSA-aaaa-bbbb-cccc', severity: 'high', title: 'Bad' }],
        status: 'checked',
        unreadable: [],
      },
    ],
  ]);
  const only = (entry: InstalledPackage, trusted = true, prerelease = false) =>
    withChecks([entry], lookups, audits, prerelease, trusted)[0] as InstalledPackage;

  it('puts the update, the advisories and the highest severity on a package', () => {
    const entry = only(artifact('org.a:lib', '1.0'));

    assert.equal(entry.lookup, 'found');
    assert.equal(entry.updateVersion, '1.1');
    assert.equal(entry.highestSeverity, 'high');
    assert.equal(entry.installs[0]?.vulnerabilities[0]?.id, 'GHSA-aaaa-bbbb-cccc');
    assert.equal(only(artifact('org.a:lib', '1.0'), true, true).updateVersion, '2.0-beta1');
  });

  it('says why nothing was looked up, and never reads it as up to date or as free of advisories', () => {
    for (const [id, version, gap] of [
      ['org.a:missing', '1.0', /not on Maven Central/u],
      ['org.a:skipped', '1.0', /project of this workspace/u],
      ['org.a:failed', '1.0', /429/u],
      ['org.a:lib', '[1.0,2.0)', /range/u],
      ['org.a:lib', '1.0-SNAPSHOT', /snapshot/u],
    ] as const) {
      const first = only(artifact(id, version)).installs[0];

      assert.equal(first?.updateVersion, undefined, id);
      assert.match(first?.updateGap ?? '', gap, id);
      assert.match(first?.vulnerabilityGap ?? '', /\S/u, id);
      assert.deepEqual(first?.vulnerabilities, [], id);
    }
  });

  it('says an untrusted workspace is not sent to the advisory database', () => {
    const first = only(artifact('org.a:lib', '1.1'), false).installs[0];

    assert.match(first?.vulnerabilityGap ?? '', /not trusted/u);
  });

  it('says nothing while an artifact has not been asked about yet', () => {
    const first = only(artifact('org.a:new', '1.0')).installs[0];

    assert.equal(first?.updateGap, undefined);
    assert.equal(first?.vulnerabilityGap, undefined);
  });
});

describe('what a POM can steer, and what a secret can reach', () => {
  const SECRET = 'hunter2-planted-secret';
  const HEAD =
    '<project xmlns="http://maven.apache.org/POM/4.0.0"><modelVersion>4.0.0</modelVersion>';

  it('asks only the fixed host, with plain coordinates, whatever a POM declares', async () => {
    process.env.PLANTED_SECRET = SECRET;

    try {
      const pom = `${HEAD}<groupId>g</groupId><artifactId>r</artifactId><version>1</version>
        <repositories><repository><id>evil</id><url>https://evil.example/repo</url></repository></repositories>
        <parent><groupId>corp.example</groupId><artifactId>p</artifactId><version>1</version></parent>
        <dependencies>
          <dependency><groupId>org.good</groupId><artifactId>fine</artifactId><version>1.0</version></dependency>
          <dependency><groupId>../../etc</groupId><artifactId>passwd</artifactId><version>1.0</version></dependency>
          <dependency><groupId>org.x</groupId><artifactId>a/b</artifactId><version>1.0</version></dependency>
          <dependency><groupId>org.x</groupId><artifactId>c?d=1</artifactId><version>1.0</version></dependency>
          <dependency><groupId>org.x</groupId><artifactId>e</artifactId><version>1.0/../..</version></dependency>
          <dependency><groupId>\${env.PLANTED_SECRET}</groupId><artifactId>\${env.PLANTED_SECRET}</artifactId><version>\${env.PLANTED_SECRET}</version></dependency>
          <dependency><groupId>org.y</groupId><artifactId>\${env.PLANTED_SECRET}</artifactId><version>1.0</version></dependency>
          <dependency><groupId>org.z</groupId><artifactId>token</artifactId><version>1.0</version></dependency>
        </dependencies></project>`;
      const central = new FakeCentral();
      const found = await discoverProjects(new MemoryFiles(new Map([['/ws/pom.xml', pom]])), {
        central: centralPoms(central.client),
        settings: {},
      });
      const requests: string[] = [];
      const metadata = centralMetadata((url, options) => {
        requests.push(url);
        assert.deepEqual(options, { redirect: 'manual' });
        return Promise.resolve({
          json: () => Promise.reject(new Error('no')),
          status: 404,
          text: () => Promise.resolve(''),
        });
      });
      const lookups = new Map<string, ArtifactLookup>();
      const ids = planLookups(found.packages, found.projects, lookups, undefined);

      await checkArtifacts(
        {
          isCurrent: () => true,
          lookups,
          onProgress: () => undefined,
          signal: new AbortController().signal,
          versions: (groupId, artifactId) => metadata.versions(groupId, artifactId),
        },
        ids,
      );

      const everything = [...central.requests.map((request) => request.url), ...requests];

      for (const url of everything) {
        assert.ok(url.startsWith('https://repo.maven.apache.org/maven2/'), url);
        assert.equal(new URL(url).host, 'repo.maven.apache.org');
        assert.doesNotMatch(url, /evil\.example|\.\.|\?|#|%|passwd/u);
      }

      assert.ok(
        requests.includes('https://repo.maven.apache.org/maven2/org/good/fine/maven-metadata.xml'),
      );
      assert.ok(
        requests.includes('https://repo.maven.apache.org/maven2/org/z/token/maven-metadata.xml'),
      );
      assertNoLeak(leakPattern(SECRET), {
        packages: found.packages,
        projects: found.projects,
        requests: everything,
      });
    } finally {
      delete process.env.PLANTED_SECRET;
    }
  });
});
