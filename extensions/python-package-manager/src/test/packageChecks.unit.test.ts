import assert from 'node:assert/strict';

import type { AuditResult } from '../../../../src/family/extension/auditResults';
import type { Advisory } from '../extension/advisories';
import type { PackageLookup } from '../extension/installedPackages';
import type { OsvQuery } from '../extension/osv';
import type { AuditRun, CheckRun } from '../extension/packageChecks';
import {
  auditPackages,
  checkPackages,
  MAX_LOOKUPS,
  planAudits,
  planLookups,
  pruneLookups,
} from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import type { IndexListing } from '../extension/pypi';
import { NotFoundError } from '../extension/pypi';
import { NO_USER_CONFIGURATION } from '../extension/userConfig';
import type { ProjectSummary } from '../shared/model';
import { fixtureWorkspace, memoryFiles } from './support/files';

const TRUSTED = { trusted: true, user: NO_USER_CONFIGURATION };
const UNTRUSTED = { ...TRUSTED, trusted: false };

const projectsOf = async (
  files: Readonly<Record<string, string>>,
): Promise<readonly ProjectSummary[]> =>
  (await discoverProjects(memoryFiles(files), TRUSTED)).projects;

const LISTING: IndexListing = {
  truncated: false,
  versions: [
    { version: '2.0.0', wheel: true, yanked: false },
    { version: '1.0.0', wheel: true, yanked: false },
  ],
};

describe('planLookups', () => {
  it('asks about every package an index may be asked for, once, by its normalised name', async () => {
    const projects = await projectsOf({
      'a/requirements.txt':
        'Alpha_Pkg==1.0\nbeta>=2\n./local\ngamma @ https://example.test/g.whl\n',
      'b/requirements.txt': 'alpha-pkg==1.1\n',
    });

    assert.deepEqual(planLookups(projects, new Map()), ['alpha-pkg', 'beta']);
  });

  it('asks about a package once for each route it is asked by, and tells OSV only what is PyPI’s alone', async () => {
    const { projects } = await discoverProjects(fixtureWorkspace(), TRUSTED);
    const corp = await projectsOf({
      'pyproject.toml':
        '[project]\nname = "a"\ndependencies = ["secret-thing==1"]\n[[tool.uv.index]]\nurl = "https://corp.example.test/simple"\n',
    });

    // Each requirements file names another with -r or -c, which may name an index, so neither is
    // asked about; the rest are locked from the scratch index.
    assert.deepEqual(planLookups(projects, new Map()), [
      'alpha',
      'alpha@i1',
      'beta-pkg@i1',
      'delta',
      'delta@i1',
      'forked@i1',
    ]);
    assert.deepEqual(planLookups(corp, new Map()), ['secret-thing@i1>pypi']);
    assert.deepEqual(planAudits(corp, new Map()), []);
    assert.deepEqual(
      planLookups((await discoverProjects(fixtureWorkspace(), UNTRUSTED)).projects, new Map()),
      ['alpha', 'delta'],
      'untrusted, nothing a workspace file routes is asked',
    );
  });

  it('keeps what was found, and asks again for what failed, was missing or was skipped', async () => {
    const projects = await projectsOf({ 'requirements.txt': 'a==1\nb==1\nc==1\nd==1\ne==1\n' });
    const lookups = new Map<string, PackageLookup>([
      ['a', { status: 'found', truncated: false, versions: [] }],
      ['b', { message: 'x', status: 'failed' }],
      ['c', { status: 'notFound' }],
      ['d', { message: 'x', status: 'skipped' }],
    ]);

    assert.deepEqual(planLookups(projects, lookups), ['b', 'c', 'd', 'e']);
  });

  it('looks only so many up, and says of the rest that they were not', async () => {
    const lines = Array.from(
      { length: MAX_LOOKUPS + 3 },
      (_, index) => `p${String(index).padStart(5, '0')}==1`,
    );
    const projects = await projectsOf({ 'requirements.txt': `${lines.join('\n')}\n` });
    const lookups = new Map<string, PackageLookup>();

    assert.equal(planLookups(projects, lookups).length, MAX_LOOKUPS);
    assert.equal(lookups.size, 3);
    assert.deepEqual(lookups.get('p01002'), {
      message: 'Only the first 1000 packages are looked up in the background, so this one was not.',
      status: 'skipped',
    });
  });

  it('forgets what was learnt about a package no project declares any more', async () => {
    const lookups = new Map<string, PackageLookup>([
      ['kept', { status: 'notFound' }],
      ['gone', { status: 'notFound' }],
    ]);

    pruneLookups(await projectsOf({ 'requirements.txt': 'Kept==1\n' }), lookups);
    assert.deepEqual([...lookups.keys()], ['kept']);
  });
});

describe('checkPackages', () => {
  function run(overrides: Partial<CheckRun> = {}): CheckRun & { progress: number } {
    const state = {
      isCurrent: () => true,
      lookups: new Map<string, PackageLookup>(),
      onProgress: () => {
        state.progress += 1;
      },
      progress: 0,
      signal: new AbortController().signal,
      versions: () => Promise.resolve(LISTING),
      ...overrides,
    };

    return state;
  }

  it('records what the index said, keeping a summary learnt earlier', async () => {
    const checks = run();
    checks.lookups.set('a', { description: 'A', status: 'found', truncated: false, versions: [] });

    await checkPackages(checks, ['a', 'b']);

    assert.deepEqual(checks.lookups.get('a'), { description: 'A', status: 'found', ...LISTING });
    assert.deepEqual(checks.lookups.get('b'), { status: 'found', ...LISTING });
    assert.ok(checks.progress >= 3);
  });

  it('says a package is not there, or that asking failed, and never one for the other', async () => {
    const checks = run({
      versions: (id) =>
        Promise.reject(
          id === 'missing'
            ? new NotFoundError(id)
            : new Error('could not reach https://user:hunter2@index.example.test/simple/x/'),
        ),
    });

    await checkPackages(checks, ['missing', 'broken']);

    assert.deepEqual(checks.lookups.get('missing'), { status: 'notFound' });
    assert.deepEqual(checks.lookups.get('broken'), {
      message: 'could not reach index.example.test',
      status: 'failed',
    });
  });

  it('records nothing once a newer refresh has superseded it, and leaves no pending lookup when aborted', async () => {
    const stale = run({ isCurrent: () => false });

    await checkPackages(stale, ['a']);
    assert.equal(stale.lookups.size, 0);

    const controller = new AbortController();
    const aborted = run({
      signal: controller.signal,
      versions: (_id, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () =>
            reject(Object.assign(new Error('aborted'), { name: 'AbortError' })),
          );
        }),
    });
    const work = checkPackages(aborted, ['a']);

    assert.deepEqual(aborted.lookups.get('a'), { status: 'pending' });
    controller.abort();
    await assert.rejects(work);
    assert.equal(aborted.lookups.has('a'), false);
  });
});

describe('planAudits', () => {
  it('asks about each version in use of each package PyPI may be asked for, and nothing else', async () => {
    const projects = await projectsOf({
      'a/requirements.txt':
        'Alpha_Pkg==1.0\nbeta>=2\n./local\ngamma @ https://example.test/g.whl\n',
      'b/requirements.txt': 'alpha-pkg==1.1\nalpha.pkg==1.0\n',
      'c/pyproject.toml':
        '[project]\nname = "c"\ndependencies = ["private-thing==1.0"]\n[[tool.uv.index]]\nurl = "https://corp.example.test/simple"\n',
    });

    assert.deepEqual(planAudits(projects, new Map()), [
      { name: 'alpha-pkg', version: '1.0' },
      { name: 'alpha-pkg', version: '1.1' },
    ]);
  });

  it('does not ask again about what was checked, and asks again about what failed', async () => {
    const projects = await projectsOf({ 'requirements.txt': 'a==1\nb==1\nc==1\n' });
    const audits = new Map<string, AuditResult>([
      ['a@1', { findings: [], status: 'checked', unreadable: [] }],
      ['b@1', { message: 'x', status: 'failed' }],
      ['c@1', { status: 'incomplete' }],
    ]);

    assert.deepEqual(planAudits(projects, audits), [
      { name: 'b', version: '1' },
      { name: 'c', version: '1' },
    ]);
  });

  it('asks about only so many packages', async () => {
    const lines = Array.from({ length: MAX_LOOKUPS + 5 }, (_, index) => `p${String(index)}==1`);

    assert.equal(
      planAudits(await projectsOf({ 'requirements.txt': `${lines.join('\n')}\n` }), new Map())
        .length,
      MAX_LOOKUPS,
    );
  });
});

describe('auditPackages', () => {
  const advisory = (id: string, fixed: string): Advisory => ({
    affected: [
      {
        name: 'a',
        ranges: [
          {
            events: [
              { kind: 'introduced', version: '0' },
              { kind: 'fixed', version: fixed },
            ],
            readable: true,
          },
        ],
        truncated: false,
        versions: new Set(),
      },
    ],
    aliases: [],
    id,
    severity: 'high',
    title: id,
  });

  function run(overrides: Partial<AuditRun> = {}): AuditRun & { asked: OsvQuery[][] } {
    const asked: OsvQuery[][] = [];

    return {
      advisory: (id) => Promise.resolve(advisory(id, '2.0')),
      asked,
      audits: new Map(),
      isCurrent: () => true,
      onProgress: () => undefined,
      query: (queries) => {
        asked.push([...queries]);
        return Promise.resolve(queries.map(() => ({ ids: ['PYSEC-2099-1'] })));
      },
      signal: new AbortController().signal,
      ...overrides,
    };
  }

  it('checks each record against the version it was named for, in PEP 440’s order', async () => {
    const audit = run();

    await auditPackages(audit, [
      { name: 'a', version: '1.9' },
      { name: 'a', version: '2.0rc1' },
      { name: 'a', version: '2.0' },
    ]);

    assert.deepEqual(
      [...audit.audits].map(([key, result]) => [
        key,
        result.status === 'checked' ? result.findings.map((finding) => finding.id) : result.status,
      ]),
      [
        ['a@1.9', ['PYSEC-2099-1']],
        ['a@2.0rc1', ['PYSEC-2099-1']],
        ['a@2.0', []],
      ],
    );
  });

  it('asks in batches of a hundred, and a batch that fails leaves only its own packages unchecked', async () => {
    const queries = Array.from({ length: 150 }, (_, index) => ({
      name: `p${String(index)}`,
      version: '1',
    }));
    const audit = run({
      query: (batch) =>
        batch.length === 100
          ? Promise.reject(new Error('api.osv.dev answered 500.'))
          : Promise.resolve(batch.map(() => ({ ids: [] }))),
    });

    await auditPackages(audit, queries);

    assert.deepEqual(audit.audits.get('p0@1'), {
      message: 'api.osv.dev answered 500.',
      status: 'failed',
    });
    assert.deepEqual(audit.audits.get('p149@1'), {
      findings: [],
      status: 'checked',
      unreadable: [],
    });
  });

  it('never calls a version clear on an answer that is not the whole, or a record it could not read', async () => {
    const audit = run({
      advisory: () => Promise.reject(new Error('not a record')),
      query: (batch) =>
        Promise.resolve(
          batch.map((_query, index) =>
            index === 0 ? { incomplete: true } : { ids: ['PYSEC-2099-1'] },
          ),
        ),
    });

    await auditPackages(audit, [
      { name: 'a', version: '1' },
      { name: 'b', version: '1' },
    ]);

    assert.deepEqual(audit.audits.get('a@1'), { status: 'incomplete' });
    assert.deepEqual(audit.audits.get('b@1'), {
      message: 'Could not read PYSEC-2099-1 (not a record).',
      status: 'failed',
    });
  });
});
