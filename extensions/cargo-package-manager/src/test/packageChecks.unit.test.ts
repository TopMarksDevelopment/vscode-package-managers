import assert from 'node:assert/strict';

import { toErrorMessage } from '../../../../src/family/extension/sourcePlace';
import { NotFoundError } from '../extension/cratesIo';
import type { IndexVersion } from '../extension/cratesIo';
import type { CrateLookup } from '../extension/installedPackages';
import { parseAdvisory } from '../extension/advisories';
import type { Advisory } from '../extension/advisories';
import { auditKey } from '../../../../src/family/extension/auditResults';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { OSV_BATCH_SIZE } from '../extension/osv';
import type { OsvAnswer, OsvQuery } from '../extension/osv';
import {
  auditCrates,
  checkCrates,
  MAX_LOOKUPS,
  planAudits,
  planLookups,
  pruneLookups,
} from '../extension/packageChecks';
import type { AuditRun, CheckRun } from '../extension/packageChecks';
import type { DependencyReference, ProjectSummary } from '../shared/model';

function project(packages: DependencyReference[], name = 'app'): ProjectSummary {
  return {
    lock: { kind: 'read', relativePath: 'Cargo.lock', version: 4 },
    name,
    notes: [],
    packages,
    relativePath: `${name}/Cargo.toml`,
    uri: `file:///work/${name}/Cargo.toml`,
  };
}

function dependency(name: string, extra: Partial<DependencyReference> = {}): DependencyReference {
  return {
    baseline: '1.0.0',
    inherited: false,
    key: name,
    kind: 'runtime',
    name,
    optional: false,
    requirement: '1',
    source: 'registry',
    ...extra,
  };
}

const index = (version: string, extra: Partial<IndexVersion> = {}): IndexVersion => ({
  dependencies: [],
  features: [],
  version,
  yanked: false,
  ...extra,
});

describe('planLookups', () => {
  it('asks about each registry crate with a locked version, once, whatever declares it', () => {
    const lookups = new Map<string, CrateLookup>();
    const names = planLookups(
      [
        project([dependency('serde'), dependency('log', { key: 'logger' })]),
        project([dependency('serde'), dependency('rand')], 'lib'),
      ],
      lookups,
    );

    assert.deepEqual(names, ['log', 'rand', 'serde']);
  });

  it('leaves out what there is nothing to compare or cannot be asked: no lock, other registries, path, git, workspace entries', () => {
    const names = planLookups(
      [
        project([
          dependency('nolock', { baseline: undefined as never }),
          dependency('private', { skippedReason: 'From the registry `x`.' }),
          dependency('local', { source: 'path' }),
          dependency('forked', { source: 'git' }),
          dependency('shared', { kind: 'workspace' }),
          dependency('real'),
        ]),
      ],
      new Map(),
    );

    assert.deepEqual(names, ['real']);
  });

  it('keeps what was found, asks again about what was not, and forgets what is no longer declared', () => {
    const lookups = new Map<string, CrateLookup>([
      ['found', { releases: [], status: 'found' }],
      ['failed', { message: 'x', status: 'failed' }],
      ['missing', { status: 'notFound' }],
      ['pending', { status: 'pending' }],
      ['gone', { releases: [], status: 'found' }],
    ]);
    const projects = [
      project(['found', 'failed', 'missing', 'pending', 'new'].map((name) => dependency(name))),
    ];

    pruneLookups(projects, lookups);

    assert.deepEqual(planLookups(projects, lookups), ['failed', 'missing', 'new', 'pending']);
    assert.equal(lookups.has('gone'), false);
  });

  it('looks up at most so many, and says which were left, never reporting them missing', () => {
    const lookups = new Map<string, CrateLookup>();
    const many = Array.from({ length: MAX_LOOKUPS + 5 }, (_, index) =>
      dependency(`crate-${String(index).padStart(5, '0')}`),
    );
    const names = planLookups([project(many)], lookups);

    assert.equal(names.length, MAX_LOOKUPS);
    const left = lookups.get(`crate-${String(MAX_LOOKUPS).padStart(5, '0')}`);

    assert.equal(left?.status, 'skipped');
    assert.match(left?.status === 'skipped' ? left.message : '', /first 1000 crates/u);
    assert.equal(lookups.size, 5);
  });
});

describe('registries, in the plans', () => {
  const mixed = project([
    dependency('serde', { baseline: '1.0.0' }),
    dependency('serde', { baseline: '9.0.0', registry: 'private', registryId: '0123456789abcdef' }),
    dependency('internal', {
      baseline: '2.0.0',
      registry: 'private',
      registryId: '0123456789abcdef',
    }),
    dependency('other', { baseline: '1.0.0', registry: 'gone', skippedReason: 'not declared' }),
  ]);

  it('looks up a registry’s crates under their own keys, apart from a crates.io crate of the same name', () => {
    assert.deepEqual(planLookups([mixed], new Map()), [
      'internal@0123456789abcdef',
      'serde',
      'serde@0123456789abcdef',
    ]);
  });

  it('never puts a registry’s crate in a question to OSV, whatever its name', () => {
    assert.deepEqual(planAudits([mixed], new Map(), true), [{ name: 'serde', version: '1.0.0' }]);
  });

  it('forgets a lookup of a registry no project names any more, and keeps the others', () => {
    const lookups = new Map<string, CrateLookup>([
      ['serde', { releases: [], status: 'found' }],
      ['serde@0123456789abcdef', { releases: [], status: 'found' }],
      ['serde@ffffffffffffffff', { releases: [], status: 'found' }],
    ]);

    pruneLookups([mixed], lookups);
    assert.deepEqual([...lookups.keys()], ['serde', 'serde@0123456789abcdef']);
  });
});

describe('checkCrates', () => {
  function run(
    versions: CheckRun['versions'],
    lookups = new Map<string, CrateLookup>(),
    overrides: Partial<CheckRun> = {},
  ): CheckRun & { progress: number } {
    const result = {
      isCurrent: () => true,
      lookups,
      onProgress: () => {
        result.progress += 1;
      },
      progress: 0,
      signal: new AbortController().signal,
      versions,
      ...overrides,
    };

    return result;
  }

  it('records each crate’s releases, with the yanked ones and the rust-version, and reports progress', async () => {
    const lookups = new Map<string, CrateLookup>();
    const current = run(
      (name) =>
        Promise.resolve([
          index('1.0.0', { rustVersion: '1.60' }),
          index('1.0.1', { yanked: true }),
          ...(name === 'serde' ? [index('1.1.0')] : []),
        ]),
      lookups,
    );

    await checkCrates(current, ['serde', 'log']);

    assert.deepEqual(lookups.get('serde'), {
      releases: [
        { rustVersion: '1.60', version: '1.0.0', yanked: false },
        { version: '1.0.1', yanked: true },
        { version: '1.1.0', yanked: false },
      ],
      status: 'found',
    });
    assert.equal(lookups.get('log')?.status, 'found');
    assert.ok(current.progress >= 2);
  });

  it('keeps a description an earlier opening found', async () => {
    const lookups = new Map<string, CrateLookup>([
      ['serde', { description: 'A framework', releases: [], status: 'found' }],
    ]);

    await checkCrates(
      run(() => Promise.resolve([index('1.0.0')]), lookups),
      ['serde'],
    );

    const found = lookups.get('serde');

    assert.equal(found?.status === 'found' ? found.description : '', 'A framework');
  });

  it('says a crate is missing only when crates.io said so, and a failure as a failure with no address', async () => {
    const lookups = new Map<string, CrateLookup>();

    await checkCrates(
      run((name) => {
        if (name === 'gone') {
          return Promise.reject(new NotFoundError(name));
        }

        return Promise.reject(
          new Error('could not reach https://user:s3cr3t-planted@index.example.test/x'),
        );
      }, lookups),
      ['gone', 'flaky'],
    );

    assert.deepEqual(lookups.get('gone'), { status: 'notFound' });
    assert.deepEqual(lookups.get('flaky'), {
      message: toErrorMessage(
        new Error('could not reach https://user:s3cr3t-planted@index.example.test/x'),
      ),
      status: 'failed',
    });
    assert.doesNotMatch(JSON.stringify([...lookups]), /s3cr3t/u);
  });

  it('records nothing once a newer refresh has superseded it, and rejects when aborted', async () => {
    const stale = new Map<string, CrateLookup>();

    await checkCrates(
      run(() => Promise.resolve([index('1.0.0')]), stale, { isCurrent: () => false }),
      ['serde'],
    );
    assert.equal(stale.size, 0);

    const controller = new AbortController();
    const aborted = new Map<string, CrateLookup>();
    const pending = checkCrates(
      run(
        (_name, signal) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () =>
              reject(new DOMException('Aborted', 'AbortError')),
            );
          }),
        aborted,
        { signal: controller.signal },
      ),
      ['serde'],
    );

    controller.abort();
    await assert.rejects(pending, (error: unknown) => (error as Error).name === 'AbortError');
    assert.equal(aborted.has('serde'), false, 'a lookup that was cut short is not left pending');
  });
});

describe('planAudits', () => {
  it('asks about each registry crate at each locked version, once, and about nothing else', () => {
    const queries = planAudits(
      [
        project([
          dependency('serde', { baseline: '1.0.229' }),
          dependency('log', { baseline: '0.4.34', key: 'logger' }),
          dependency('private', { skippedReason: 'From the registry `x`.' }),
          dependency('local', { source: 'path' }),
          dependency('forked', { source: 'git' }),
          dependency('shared', { kind: 'workspace' }),
          dependency('nolock', { baseline: undefined as never }),
        ]),
        project(
          [dependency('serde', { baseline: '1.0.229' }), dependency('log', { baseline: '0.3.9' })],
          'lib',
        ),
      ],
      new Map(),
      true,
    );

    assert.deepEqual(queries, [
      { name: 'log', version: '0.3.9' },
      { name: 'log', version: '0.4.34' },
      { name: 'serde', version: '1.0.229' },
    ]);
  });

  it('keeps what was checked, and asks again about what failed or was not complete', () => {
    const queries = planAudits(
      [project(['a', 'b', 'c', 'd'].map((name) => dependency(name)))],
      new Map<string, AuditResult>([
        [auditKey('a', '1.0.0'), { findings: [], status: 'checked', unreadable: [] }],
        [auditKey('b', '1.0.0'), { message: 'x', status: 'failed' }],
        [auditKey('c', '1.0.0'), { status: 'incomplete' }],
      ]),
      true,
    );

    assert.deepEqual(
      queries.map((query) => query.name),
      ['b', 'c', 'd'],
    );
  });

  it('asks OSV about nothing until the workspace is trusted (the before-trust rule, point 6)', () => {
    const projects = [project([dependency('serde', { baseline: '1.0.229' })])];

    assert.deepEqual(planAudits(projects, new Map(), false), []);
    assert.deepEqual(planAudits(projects, new Map(), true), [
      { name: 'serde', version: '1.0.229' },
    ]);
  });

  it('asks about at most so many crates', () => {
    const many = Array.from({ length: MAX_LOOKUPS + 5 }, (_, index) =>
      dependency(`crate-${String(index).padStart(5, '0')}`),
    );

    assert.equal(planAudits([project(many)], new Map(), true).length, MAX_LOOKUPS);
  });
});

describe('auditCrates', () => {
  const SMALLVEC = {
    affected: [
      {
        package: { ecosystem: 'crates.io', name: 'smallvec' },
        ranges: [{ events: [{ introduced: '1.0.0' }, { fixed: '1.6.1' }], type: 'SEMVER' }],
      },
    ],
    aliases: ['RUSTSEC-2021-0003'],
    database_specific: { severity: 'CRITICAL' },
    id: 'GHSA-43w2-9j62-hq99',
    summary: 'Buffer overflow',
  };

  function ports(
    answers: (queries: readonly OsvQuery[]) => OsvAnswer[] | Error,
    overrides: Partial<AuditRun> = {},
  ): AuditRun & { asked: OsvQuery[][]; progress: number } {
    const result = {
      advisory: (id: string) =>
        id === 'GHSA-43w2-9j62-hq99'
          ? Promise.resolve(parseAdvisory(SMALLVEC, id) as Advisory)
          : Promise.reject(new Error(`${id} was not found.`)),
      asked: [] as OsvQuery[][],
      audits: new Map<string, AuditResult>(),
      isCurrent: () => true,
      onProgress: () => {
        result.progress += 1;
      },
      progress: 0,
      query: (queries: readonly OsvQuery[]) => {
        result.asked.push([...queries]);
        const answer = answers(queries);

        return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer);
      },
      signal: new AbortController().signal,
      ...overrides,
    };

    return result;
  }

  it('records what applies to each crate and version, from the records OSV named', async () => {
    const run = ports(() => [
      { ids: ['GHSA-43w2-9j62-hq99'] },
      { ids: [] },
      { ids: ['GHSA-43w2-9j62-hq99'] },
    ]);

    await auditCrates(run, [
      { name: 'smallvec', version: '1.6.0' },
      { name: 'serde', version: '1.0.229' },
      { name: 'smallvec', version: '1.6.1' },
    ]);

    const [affected, clear, fixed] = ['smallvec@1.6.0', 'serde@1.0.229', 'smallvec@1.6.1'].map(
      (key) => run.audits.get(key),
    );

    assert.equal(
      affected?.status === 'checked' ? affected.findings[0]?.id : '',
      'GHSA-43w2-9j62-hq99',
    );
    assert.deepEqual(clear, { findings: [], status: 'checked', unreadable: [] });
    // OSV said it applied; the record's own ranges do not include 1.6.1, so it is dropped.
    assert.deepEqual(fixed, { findings: [], status: 'checked', unreadable: [] });
    assert.ok(run.progress >= 1);
  });

  it('asks each record once, however many crates it was named for', async () => {
    let fetched = 0;
    const run = ports(() => [{ ids: ['GHSA-43w2-9j62-hq99'] }, { ids: ['GHSA-43w2-9j62-hq99'] }], {
      advisory: (id: string) => {
        fetched += 1;
        return Promise.resolve(parseAdvisory(SMALLVEC, id) as Advisory);
      },
    });

    await auditCrates(run, [
      { name: 'smallvec', version: '1.0.0' },
      { name: 'smallvec', version: '1.1.0' },
    ]);

    assert.equal(fetched, 1);
  });

  it('asks in batches, and a batch that fails leaves only its own crates unchecked, with the reason', async () => {
    const queries = Array.from({ length: OSV_BATCH_SIZE + 3 }, (_, index) => ({
      name: `crate-${String(index)}`,
      version: '1.0.0',
    }));
    let call = 0;
    const run = ports((batch) =>
      (call += 1) === 1
        ? batch.map(() => ({ ids: [] }))
        : new Error('could not reach https://u:s3cr3t-planted@osv.example.test/x'),
    );

    await auditCrates(run, queries);

    assert.equal(run.asked.length, 2);
    assert.equal(run.asked[0]?.length, OSV_BATCH_SIZE);
    assert.equal(run.audits.get('crate-0@1.0.0')?.status, 'checked');
    assert.equal(run.audits.get(`crate-${String(OSV_BATCH_SIZE)}@1.0.0`)?.status, 'failed');
    assert.doesNotMatch(JSON.stringify([...run.audits]), /s3cr3t/u);
  });

  it('says a crate is unchecked when a record it names could not be read, or the answer is incomplete', async () => {
    const run = ports(() => [{ ids: ['RUSTSEC-2099-0001'] }, { incomplete: true }]);

    await auditCrates(run, [
      { name: 'a', version: '1.0.0' },
      { name: 'b', version: '1.0.0' },
    ]);

    const failed = run.audits.get('a@1.0.0');

    assert.equal(failed?.status, 'failed');
    assert.match(failed?.status === 'failed' ? failed.message : '', /RUSTSEC-2099-0001/u);
    assert.deepEqual(run.audits.get('b@1.0.0'), { status: 'incomplete' });
  });

  it('records nothing once a newer refresh has superseded it, and rejects when aborted', async () => {
    const stale = ports(() => [{ ids: [] }], { isCurrent: () => false });

    await auditCrates(stale, [{ name: 'a', version: '1.0.0' }]);
    assert.equal(stale.audits.size, 0);

    const controller = new AbortController();
    const aborted = ports(
      () => {
        controller.abort();
        return [{ ids: [] }];
      },
      { signal: controller.signal },
    );

    await assert.rejects(
      auditCrates(aborted, [{ name: 'a', version: '1.0.0' }]),
      (error: unknown) => (error as Error).name === 'AbortError',
    );
  });
});
