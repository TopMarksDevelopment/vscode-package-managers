import assert from 'node:assert/strict';

import { parseGoMod } from '../extension/goMod';
import type { AuditResult } from '../../../../src/family/extension/auditResults';
import { auditKey } from '../../../../src/family/extension/auditResults';
import type { ModuleLookup } from '../extension/installedPackages';
import { NotFoundError, SkippedError } from '../extension/moduleProxy';
import {
  auditModules,
  checkModules,
  foundLookup,
  MAX_LOOKUPS,
  planAudits,
  planLookups,
  pinnedModules,
  pruneLookups,
} from '../extension/packageChecks';
import { discoverProjects } from '../extension/projects';
import { memoryFiles } from './support/files';

const projectsOf = async (files: Record<string, string>) =>
  (await discoverProjects(memoryFiles(files))).projects;

const GO_MOD = [
  'module example.test/app',
  'require (',
  '\texample.test/alpha v1.2.0',
  '\texample.test/beta v1.0.0',
  '\texample.test/pseudo v0.0.0-20240102030405-abcdef123456',
  '\texample.test/replaced v1.0.0',
  '\texample.test/incompatible v2.0.0+incompatible',
  '\tmyapp/local v1.0.0',
  '\tprivate.example/secret v1.0.0',
  ')',
  'replace example.test/replaced => ../x',
].join('\n');

describe('planLookups', () => {
  it('asks about each module a proxy could serve, once, leaving out what is replaced or not worth asking', async () => {
    const projects = await projectsOf({
      'a/go.mod': GO_MOD,
      'b/go.mod': 'module example.test/b\nrequire example.test/alpha v1.1.0\n',
    });

    // A module pinned to a commit is asked about too, to find the release that may follow it.
    assert.deepEqual(planLookups(projects, new Map()), [
      'example.test/alpha',
      'example.test/beta',
      'example.test/incompatible',
      'example.test/pseudo',
      'private.example/secret',
    ]);
  });

  it('asks again a found module that lacks the release times a pin now needs, and only that one', async () => {
    const projects = await projectsOf({ 'a/go.mod': GO_MOD });
    const base = { goLines: new Map(), retractions: [], status: 'found' as const, versions: [] };
    const lookups = new Map<string, ModuleLookup>([
      ['example.test/alpha', base],
      ['example.test/beta', base],
      ['example.test/incompatible', base],
      ['example.test/pseudo', base],
      ['private.example/secret', base],
    ]);

    assert.deepEqual(planLookups(projects, lookups), ['example.test/pseudo']);

    lookups.set('example.test/pseudo', { ...base, times: new Map() });
    assert.deepEqual(planLookups(projects, lookups), [], 'asked for them, whatever was read');
  });

  it('names the modules some project pins to a commit, and not one that project replaces', async () => {
    const projects = await projectsOf({
      'a/go.mod': `${GO_MOD}\nrequire example.test/pseudo2 v0.0.0-20240102030405-abcdef123456\nreplace example.test/pseudo2 => ../y\n`,
      'b/go.mod': 'module example.test/b\nrequire example.test/alpha v1.1.0\n',
    });

    assert.deepEqual([...pinnedModules(projects)], ['example.test/pseudo']);
  });

  it('keeps what was found, asks again what failed, and names those beyond the limit as not looked up', async () => {
    const many = Array.from(
      { length: MAX_LOOKUPS + 5 },
      (_, index) => `\texample.test/m${String(index).padStart(5, '0')} v1.0.0`,
    );
    const projects = await projectsOf({
      'go.mod': `module example.test/app\nrequire (\n${many.join('\n')}\n)\n`,
    });
    const lookups = new Map<string, ModuleLookup>([
      [
        'example.test/m00000',
        { goLines: new Map(), retractions: [], status: 'found', versions: [] },
      ],
      ['example.test/m00001', { message: 'x', status: 'failed' }],
    ]);
    const planned = planLookups(projects, lookups);

    assert.equal(planned.length, MAX_LOOKUPS);
    assert.ok(!planned.includes('example.test/m00000'));
    assert.ok(planned.includes('example.test/m00001'));
    assert.equal(
      lookups.get(`example.test/m${String(MAX_LOOKUPS + 4).padStart(5, '0')}`)?.status,
      'skipped',
    );
  });

  it('forgets modules no project requires any more', async () => {
    const projects = await projectsOf({
      'go.mod': 'module example.test/app\nrequire example.test/alpha v1.0.0\n',
    });
    const lookups = new Map<string, ModuleLookup>([
      ['example.test/alpha', { status: 'notFound' }],
      ['example.test/gone', { status: 'notFound' }],
    ]);

    pruneLookups(projects, lookups);
    assert.deepEqual([...lookups.keys()], ['example.test/alpha']);
  });
});

describe('checkModules', () => {
  const listing = { latest: 'v1.3.0', versions: ['v1.3.0', 'v1.2.0', 'v1.1.0'] };
  const baseRun = (lookups: Map<string, ModuleLookup>) => ({
    isCurrent: () => true,
    lookups,
    moduleFile: (_path: string, version: string) =>
      Promise.resolve(
        parseGoMod(
          version === 'v1.3.0'
            ? '// Deprecated: use beta.\nmodule example.test/a\ngo 1.23\nretract v1.3.0\n'
            : `module example.test/a\ngo 1.21\n`,
        ),
      ),
    onProgress: () => undefined,
    signal: new AbortController().signal,
    versions: () => Promise.resolve(listing),
  });

  it('records what a module’s newest go.mod says, and the go line of the versions an update may take', async () => {
    const lookups = new Map<string, ModuleLookup>();

    await checkModules(baseRun(lookups), ['example.test/a']);

    const found = lookups.get('example.test/a');

    assert.equal(found?.status, 'found');

    if (found?.status === 'found') {
      assert.equal(found.deprecated, 'use beta.');
      assert.deepEqual(found.retractions, [{ high: 'v1.3.0', low: 'v1.3.0' }]);
      assert.deepEqual(found.versions, ['v1.3.0', 'v1.2.0', 'v1.1.0']);
      assert.equal(found.goLines.get('v1.3.0'), '1.23');
      assert.equal(found.goLines.get('v1.2.0'), '1.21', 'the highest that is not retracted');
      assert.equal(found.goLines.get('v1.1.0'), undefined, 'and no other is asked for');
    }
  });

  it('records a missing module, a module not asked about and a failure each as itself', async () => {
    const lookups = new Map<string, ModuleLookup>();
    const errors: Record<string, Error> = {
      'example.test/missing': new NotFoundError('no'),
      'example.test/private': new SkippedError('It is private (GOPRIVATE).'),
      'example.test/down': new Error('proxy.example.com answered 500.'),
    };

    await checkModules(
      { ...baseRun(lookups), versions: (path) => Promise.reject(errors[path] ?? new Error('?')) },
      Object.keys(errors),
    );
    assert.equal(lookups.get('example.test/missing')?.status, 'notFound');
    assert.deepEqual(lookups.get('example.test/private'), {
      message: 'It is private (GOPRIVATE).',
      status: 'skipped',
    });
    assert.deepEqual(lookups.get('example.test/down'), {
      message: 'proxy.example.com answered 500.',
      status: 'failed',
    });
  });

  it('records nothing once a newer refresh has superseded it, and leaves no pending lookup when aborted', async () => {
    const stale = new Map<string, ModuleLookup>();

    await checkModules({ ...baseRun(stale), isCurrent: () => false }, ['example.test/a']);
    assert.equal(stale.size, 0);

    const controller = new AbortController();
    const aborted = new Map<string, ModuleLookup>();

    await assert.rejects(
      checkModules(
        {
          ...baseRun(aborted),
          signal: controller.signal,
          versions: () => {
            controller.abort();
            return Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
          },
        },
        ['example.test/a'],
      ),
    );
    assert.equal(aborted.has('example.test/a'), false);
  });

  describe('for a module pinned to a commit', () => {
    const modFile = () => Promise.resolve(parseGoMod('module example.test/a\ngo 1.21\n'));
    const asked: string[] = [];
    const releaseTime = (version: string): Promise<string> => {
      asked.push(version);
      return Promise.resolve(`2023-0${String(asked.length)}-01T00:00:00Z`);
    };

    beforeEach(() => {
      asked.length = 0;
    });

    it('reads the times of the versions an update may move to, and of no other', async () => {
      const found = await foundLookup(
        { versions: ['v1.4.0-rc.1', 'v1.3.0', 'v1.2.0'] },
        modFile,
        undefined,
        releaseTime,
      );

      assert.deepEqual(asked, ['v1.4.0-rc.1', 'v1.3.0'], 'the highest, and the highest release');
      assert.deepEqual(
        [...(found.status === 'found' ? (found.times ?? []) : [])],
        [
          ['v1.4.0-rc.1', '2023-01-01T00:00:00Z'],
          ['v1.3.0', '2023-02-01T00:00:00Z'],
        ],
      );
    });

    it('asks once for a version that is both, and passes over a retracted one', async () => {
      const retracting = () =>
        Promise.resolve(parseGoMod('module example.test/a\ngo 1.21\nretract v1.3.0\n'));

      await foundLookup({ versions: ['v1.3.0', 'v1.2.0'] }, retracting, undefined, releaseTime);
      assert.deepEqual(
        asked,
        ['v1.2.0'],
        'v1.3.0 is retracted, v1.2.0 is both the highest and a release',
      );

      asked.length = 0;
      await foundLookup({ versions: ['v1.3.0', 'v1.2.0'] }, modFile, undefined, releaseTime);
      assert.deepEqual(asked, ['v1.3.0']);
    });

    it('asks for no time when none is wanted, which is every module not pinned', async () => {
      const found = await foundLookup({ versions: ['v1.3.0', 'v1.2.0'] }, modFile);

      assert.equal(found.status === 'found' ? found.times : 'not found', undefined);
    });

    it('keeps the module, without that time, when a time cannot be read, and stops when aborted', async () => {
      const failing = (version: string): Promise<string> =>
        version === 'v1.3.0'
          ? Promise.reject(new Error('bad'))
          : Promise.resolve('2023-01-01T00:00:00Z');
      const found = await foundLookup(
        { versions: ['v1.3.0-rc.1', 'v1.3.0'] },
        modFile,
        undefined,
        failing,
      );

      assert.equal(found.status, 'found');
      assert.deepEqual(
        [...(found.status === 'found' ? (found.times ?? []) : [])],
        [['v1.3.0-rc.1', '2023-01-01T00:00:00Z']],
      );

      const controller = new AbortController();
      controller.abort();
      await assert.rejects(
        foundLookup({ versions: ['v1.3.0'] }, modFile, controller.signal, () => {
          throw new DOMException('aborted', 'AbortError');
        }),
        { name: 'AbortError' },
      );
    });

    it('is asked for by checkModules for the pinned modules only', async () => {
      const lookups = new Map<string, ModuleLookup>();
      const run = {
        ...baseRun(lookups),
        pinned: new Set(['example.test/a']),
        releaseTime: (_path: string, version: string) => releaseTime(version),
      };

      await checkModules(run, ['example.test/a', 'example.test/b']);

      assert.equal(
        (lookups.get('example.test/a') as { times?: unknown }).times !== undefined,
        true,
      );
      assert.equal((lookups.get('example.test/b') as { times?: unknown }).times, undefined);
    });
  });

  it('keeps a module whose go.mod cannot be read, with the facts it has', async () => {
    const listingOnly = await foundLookup(listing, () => Promise.reject(new Error('bad')));

    assert.equal(listingOnly.status, 'found');
    assert.deepEqual(listingOnly.status === 'found' ? listingOnly.versions : [], listing.versions);
  });
});

describe('planAudits and auditModules', () => {
  it('asks about release versions of modules that are neither private, replaced, pseudo nor +incompatible', async () => {
    const projects = await projectsOf({
      'a/go.mod': GO_MOD,
      'b/go.mod': 'module example.test/b\nrequire example.test/alpha v1.1.0\n',
    });
    const isPrivate = (path: string): boolean => path.startsWith('private.example/');

    assert.deepEqual(planAudits(projects, new Map(), isPrivate), [
      { name: 'example.test/alpha', version: 'v1.1.0' },
      { name: 'example.test/alpha', version: 'v1.2.0' },
      { name: 'example.test/beta', version: 'v1.0.0' },
    ]);
  });

  it('does not ask again what was checked, but asks again what failed', async () => {
    const projects = await projectsOf({
      'go.mod':
        'module example.test/app\nrequire example.test/alpha v1.2.0\nrequire example.test/beta v1.0.0\n',
    });
    const audits = new Map<string, AuditResult>([
      [
        auditKey('example.test/alpha', 'v1.2.0'),
        { findings: [], status: 'checked', unreadable: [] },
      ],
      [auditKey('example.test/beta', 'v1.0.0'), { message: 'x', status: 'failed' }],
    ]);

    assert.deepEqual(
      planAudits(projects, audits, () => false),
      [{ name: 'example.test/beta', version: 'v1.0.0' }],
    );
  });

  const record = (id: string, fixed: string) => ({
    affected: [
      {
        name: 'example.test/a',
        ranges: [
          {
            events: [
              { kind: 'introduced' as const, version: 'v0.0.0-0' },
              { kind: 'fixed' as const, version: fixed },
            ],
            readable: true,
          },
        ],
        truncated: false,
        versions: new Set<string>(),
      },
    ],
    aliases: [],
    id,
    severity: 'high' as const,
    title: id,
  });

  it('checks each version against the records OSV named, and records a failure only for what it was about', async () => {
    const audits = new Map<string, AuditResult>();
    const queries = [
      { name: 'example.test/a', version: 'v1.0.0' },
      { name: 'example.test/a', version: 'v1.5.0' },
      { name: 'example.test/b', version: 'v1.0.0' },
      { name: 'example.test/c', version: 'v1.0.0' },
    ];

    await auditModules(
      {
        advisory: (id) =>
          id === 'GHSA-0000-0000-0001'
            ? Promise.resolve(record(id, 'v1.2.0'))
            : Promise.reject(new Error('gone')),
        audits,
        isCurrent: () => true,
        onProgress: () => undefined,
        query: () =>
          Promise.resolve([
            { ids: ['GHSA-0000-0000-0001'] },
            { ids: ['GHSA-0000-0000-0001'] },
            { ids: ['GHSA-0000-0000-0002'] },
            { incomplete: true },
          ]),
        signal: new AbortController().signal,
      },
      queries,
    );

    const first = audits.get(auditKey('example.test/a', 'v1.0.0'));

    assert.equal(first?.status, 'checked');
    assert.equal(first?.status === 'checked' ? first.findings.length : -1, 1);
    const fixed = audits.get(auditKey('example.test/a', 'v1.5.0'));

    assert.equal(fixed?.status === 'checked' ? fixed.findings.length : -1, 0);
    assert.equal(audits.get(auditKey('example.test/b', 'v1.0.0'))?.status, 'failed');
    assert.equal(audits.get(auditKey('example.test/c', 'v1.0.0'))?.status, 'incomplete');
  });

  it('is never "no vulnerabilities" because a request failed', async () => {
    const audits = new Map<string, AuditResult>();

    await auditModules(
      {
        advisory: () => Promise.reject(new Error('x')),
        audits,
        isCurrent: () => true,
        onProgress: () => undefined,
        query: () => Promise.reject(new Error('osv.example answered 500.')),
        signal: new AbortController().signal,
      },
      [{ name: 'example.test/a', version: 'v1.0.0' }],
    );
    assert.deepEqual(audits.get(auditKey('example.test/a', 'v1.0.0')), {
      message: 'osv.example answered 500.',
      status: 'failed',
    });
  });

  it('asks in batches of a hundred, so one that fails leaves only its own modules unchecked', async () => {
    const audits = new Map<string, AuditResult>();
    const queries = Array.from({ length: 250 }, (_, index) => ({
      name: `example.test/m${String(index).padStart(3, '0')}`,
      version: 'v1.0.0',
    }));
    const sizes: number[] = [];

    await auditModules(
      {
        advisory: () => Promise.reject(new Error('x')),
        audits,
        isCurrent: () => true,
        onProgress: () => undefined,
        query: (batch) => {
          sizes.push(batch.length);
          return batch[0]?.name === 'example.test/m100'
            ? Promise.reject(new Error('down'))
            : Promise.resolve(batch.map(() => ({ ids: [] })));
        },
        signal: new AbortController().signal,
      },
      queries,
    );
    assert.deepEqual(sizes.sort(), [100, 100, 50]);
    assert.equal(audits.get(auditKey('example.test/m000', 'v1.0.0'))?.status, 'checked');
    assert.equal(audits.get(auditKey('example.test/m150', 'v1.0.0'))?.status, 'failed');
    assert.equal(audits.get(auditKey('example.test/m249', 'v1.0.0'))?.status, 'checked');
  });
});
