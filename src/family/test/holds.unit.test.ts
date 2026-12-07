import assert from 'node:assert/strict';

import type { HoldStorage } from '../extension/holds';
import {
  HOLDS_KEY,
  HoldStore,
  MAX_HOLDS,
  applyHold,
  watchHeldVersions,
  workspaceShareGroup,
} from '../extension/holds';
import { STALE_PROJECT } from '../extension/knownProjects';

function memory(initial?: unknown): HoldStorage & { readonly values: Map<string, unknown> } {
  const values = new Map<string, unknown>(initial === undefined ? [] : [[HOLDS_KEY, initial]]);
  return {
    get: <T>(key: string, fallback: T): T => (values.has(key) ? (values.get(key) as T) : fallback),
    update: (key: string, value: unknown) => {
      values.set(key, value);
      return Promise.resolve();
    },
    values,
  };
}

const WEB = 'file:///web/App.csproj';
const API = 'file:///api/Api.csproj';
const lower = (name: string): string => name.toLowerCase();

function installed(
  id: string,
  ...projects: string[]
): { id: string; installs: { held?: 'here' | 'shared'; projectUri: string }[] } {
  return { id, installs: projects.map((projectUri) => ({ projectUri })) };
}

describe('HoldStore', () => {
  it('holds a package in the given projects only', async () => {
    const store = new HoldStore(memory(), lower);
    await store.set([WEB], 'Serilog', true);

    assert.equal(store.isHeld(WEB, 'Serilog'), true);
    assert.equal(store.isHeld(API, 'Serilog'), false);
    assert.equal(store.isHeld(WEB, 'Polly'), false);
  });

  it('matches by the manager’s canonical name, so writing it differently does not slip a hold', async () => {
    const store = new HoldStore(memory(), lower);
    await store.set([WEB], 'Serilog', true);

    assert.equal(store.isHeld(WEB, 'SERILOG'), true);
    assert.equal(new HoldStore(memory(), (name) => name).isHeld(WEB, 'serilog'), false);
  });

  it('releases in the given projects and keeps the rest', async () => {
    const store = new HoldStore(memory(), lower);
    await store.set([WEB, API], 'Serilog', true);
    await store.set([WEB], 'serilog', false);

    assert.equal(store.isHeld(WEB, 'Serilog'), false);
    assert.equal(store.isHeld(API, 'Serilog'), true);
  });

  it('keeps holds across a new store over the same storage, as across a reload', async () => {
    const storage = memory();
    await new HoldStore(storage, lower).set([API], 'Polly', true);

    assert.equal(new HoldStore(storage, lower).isHeld(API, 'polly'), true);
  });

  it('stores each hold once, however often it is set', async () => {
    const storage = memory();
    const store = new HoldStore(storage, lower);
    await store.set([WEB, WEB], 'Serilog', true);
    await store.set([WEB], 'SERILOG', true);

    assert.deepEqual(storage.values.get(HOLDS_KEY), [[WEB, 'serilog']]);
  });

  it('refuses a new hold past the limit, and still allows a release', async () => {
    const full = Array.from({ length: MAX_HOLDS }, (_, index) => [
      `file:///p${String(index)}`,
      'x',
    ]);
    const store = new HoldStore(memory(full), lower);

    assert.match((await store.set([WEB], 'Serilog', true)) ?? '', /At most 1,000 packages/u);
    assert.equal(store.isHeld(WEB, 'Serilog'), false);
    assert.equal(await store.set(['file:///p0'], 'x', false), undefined);
    assert.equal(store.isHeld('file:///p0', 'x'), false);
  });

  it('drops damaged stored entries one by one, keeping the good ones', () => {
    const store = new HoldStore(
      memory([
        [WEB, 'serilog'],
        'not an entry',
        [API],
        [API, 7],
        ['', 'polly'],
        [API, ''],
        ['x'.repeat(4097), 'polly'],
        [API, 'polly'],
      ]),
      lower,
    );

    assert.equal(store.isHeld(WEB, 'Serilog'), true);
    assert.equal(store.isHeld(API, 'Polly'), true);
  });

  it('reads anything but a list as no holds', () => {
    for (const stored of [null, 'serilog', { [WEB]: 'serilog' }, 7]) {
      assert.equal(new HoldStore(memory(stored), lower).isHeld(WEB, 'serilog'), false);
    }
  });

  it('marks held installs for the view, and leaves them out for a plan', async () => {
    const store = new HoldStore(memory(), lower);
    await store.set([WEB], 'Serilog', true);
    await store.set([WEB], 'Polly', true);
    const packages = [
      installed('Serilog', WEB, API),
      installed('Polly', WEB),
      installed('NUnit', API),
    ];

    assert.deepEqual(
      store
        .mark(packages)
        .map((entry) => [entry.id, entry.installs.map((install) => install.held ?? false)]),
      [
        ['Serilog', ['here', false]],
        ['Polly', ['here']],
        ['NUnit', [false]],
      ],
    );
    assert.deepEqual(
      store
        .without(packages)
        .map((entry) => [entry.id, entry.installs.map((install) => install.projectUri)]),
      [
        ['Serilog', [API]],
        ['NUnit', [API]],
      ],
    );
  });

  it('holds what shares a lock or version file with a held project, and only that', async () => {
    const MEMBER_A = 'file:///ws/a/Cargo.toml';
    const MEMBER_B = 'file:///ws/b/Cargo.toml';
    const ALONE = 'file:///solo/Cargo.toml';
    const group = (uri: string): string => (uri.startsWith('file:///ws/') ? 'file:///ws' : uri);
    const store = new HoldStore(memory(), lower);
    await store.set([MEMBER_A], 'serde', true);
    const packages = [installed('serde', MEMBER_A, MEMBER_B, ALONE)];

    assert.deepEqual(
      store.mark(packages, group)[0]?.installs.map((install) => install.held ?? false),
      ['here', 'shared', false],
    );
    assert.deepEqual(
      store.without(packages, group)[0]?.installs.map((install) => install.projectUri),
      [ALONE],
    );
    // Without a group, each project stands alone.
    assert.deepEqual(
      store.without(packages)[0]?.installs.map((install) => install.projectUri),
      [MEMBER_B, ALONE],
    );
  });

  it('refuses a name or project URI past its limit, or with a NUL, and stores nothing', async () => {
    const storage = memory();
    const store = new HoldStore(storage, lower);

    for (const [uris, name] of [
      [[WEB], 'x'.repeat(513)],
      [[WEB], 'a\u0000b'],
      [['file:///'.padEnd(4097, 'x')], 'Serilog'],
      [['file:///a\u0000b'], 'Serilog'],
      [[WEB], ''],
    ] as const) {
      assert.equal(await store.set(uris, name, true), 'That package cannot be held.');
    }

    assert.equal(storage.values.has(HOLDS_KEY), false);
  });

  it('puts stored names in canonical form again, and drops a stored NUL', () => {
    const store = new HoldStore(
      memory([
        [WEB, 'Serilog'],
        [WEB, 'SERILOG'],
        [API, 'a\u0000b'],
        ['file:///x\u0000y', 'Polly'],
      ]),
      lower,
    );

    assert.equal(store.isHeld(WEB, 'serilog'), true);
    assert.equal(store.isHeld(API, 'a'), false);
    assert.equal(store.isHeld('file:///x', 'Polly'), false);
  });

  it('drops a stored name the manager’s rule refuses, and refuses to hold one, without throwing', async () => {
    const strict = (name: string): string => {
      if (name.includes('!')) {
        throw new Error(`${name} is not a valid package name.`);
      }
      return name.toLowerCase();
    };
    const store = new HoldStore(
      memory([
        [WEB, 'bad!'],
        [WEB, 'Good'],
      ]),
      strict,
    );

    assert.equal(store.isHeld(WEB, 'good'), true);
    assert.deepEqual(store.mark([installed('Good', WEB)])[0]?.installs[0]?.held, 'here');
    assert.equal(await store.set([WEB], 'worse!', true), 'That package cannot be held.');
    // Nor do the checks throw when a package listed has a name the rule refuses.
    assert.equal(store.isHeld(WEB, 'worse!'), false);
    assert.deepEqual(store.mark([installed('worse!', WEB)])[0]?.installs[0]?.held, undefined);
    const errors: string[] = [];
    await applyHold({
      packages: [installed('worse!', WEB)],
      projects: [{ uri: WEB }],
      request: { held: true, id: 'worse!', projectUris: [WEB] },
      showError: (message) => errors.push(message),
      store,
    });
    assert.equal(errors.length, 1);
  });

  it('at the limit, drops holds on projects or packages that are gone before refusing', async () => {
    const full = Array.from({ length: MAX_HOLDS }, (_, index) => [WEB, `p${index}`]);
    const storage = memory(full);
    const store = new HoldStore(storage, lower);

    assert.match((await store.set([API], 'Serilog', true)) ?? '', /At most 1,000/u);
    assert.equal(await store.set([API], 'Serilog', true, (_uri, name) => name === 'p0'), undefined);
    assert.equal(store.isHeld(API, 'Serilog'), true);
    assert.equal(store.isHeld(WEB, 'p0'), false);
    assert.equal(store.isHeld(WEB, 'p1'), true);
  });

  it('marks by a per-install share key across packages, as a Maven property shares', async () => {
    const store = new HoldStore(memory(), (name) => name);
    await store.set([WEB], 'guava', true);
    const place = (id: string, install: { projectUri: string }): string =>
      id.startsWith('guava') ? 'guava.version' : `${install.projectUri}|${id}`;
    const marked = store.markBy(
      [installed('guava', WEB, API), installed('guava-testlib', API), installed('slf4j', WEB)],
      place,
    );

    assert.deepEqual(
      marked.map((entry) => [entry.id, entry.installs.map((install) => install.held ?? false)]),
      [
        ['guava', ['here', 'shared']],
        ['guava-testlib', ['shared']],
        ['slf4j', [false]],
      ],
    );
  });

  it('groups the members of one workspace, and leaves a project of none alone', () => {
    const group = workspaceShareGroup([
      { uri: 'a', workspace: { uri: 'ws' } },
      { uri: 'b', workspace: { uri: 'ws' } },
      { uri: 'c' },
    ]);

    assert.deepEqual(['a', 'b', 'c', 'unknown'].map(group), ['ws', 'ws', 'c', 'unknown']);
  });
});

describe('applyHold', () => {
  const projects = [{ uri: WEB }, { uri: API }];
  const packages = [installed('Serilog', WEB), installed('Polly', WEB, API)];

  async function apply(
    store: HoldStore,
    request: { held: boolean; id: string; projectUris: string[] },
  ): Promise<string[]> {
    const errors: string[] = [];
    await applyHold({ packages, projects, request, showError: (m) => errors.push(m), store });
    return errors;
  }

  it('holds a listed package in known projects', async () => {
    const store = new HoldStore(memory(), lower);

    assert.deepEqual(await apply(store, { held: true, id: 'polly', projectUris: [WEB, API] }), []);
    assert.equal(store.isHeld(API, 'Polly'), true);
  });

  it('refuses a project the host does not know, holding nothing', async () => {
    const store = new HoldStore(memory(), lower);

    assert.deepEqual(
      await apply(store, { held: true, id: 'Polly', projectUris: [WEB, 'file:///gone'] }),
      [STALE_PROJECT],
    );
    assert.equal(store.isHeld(WEB, 'Polly'), false);
  });

  it('refuses a new hold where the host does not list the package, but allows a release', async () => {
    const storage = memory([[API, 'serilog']]);
    const store = new HoldStore(storage, lower);

    assert.match(
      (await apply(store, { held: true, id: 'Serilog', projectUris: [API] }))[0] ?? '',
      /not in that project any more/u,
    );
    assert.deepEqual(await apply(store, { held: false, id: 'Serilog', projectUris: [API] }), []);
    assert.equal(store.isHeld(API, 'Serilog'), false);
  });

  it('at the limit, makes room by dropping holds on what the host no longer lists', async () => {
    const full = Array.from({ length: MAX_HOLDS }, (_, index) => [API, `gone${index}`]);
    const store = new HoldStore(memory(full), lower);

    assert.deepEqual(await apply(store, { held: true, id: 'Serilog', projectUris: [WEB] }), []);
    assert.equal(store.isHeld(WEB, 'Serilog'), true);
    assert.equal(store.isHeld(API, 'gone0'), false);
  });
});

describe('watchHeldVersions', () => {
  const at = (version: string, held?: 'here' | 'shared') => ({
    id: 'serde',
    installs: [{ projectName: 'web', projectUri: WEB, version, ...(held ? { held } : {}) }],
  });

  it('names a held install the run moved, with both versions', () => {
    const moved = watchHeldVersions([at('1.0.0', 'shared')], (install) => install.version);

    assert.match(moved([at('1.1.0')]) ?? '', /serde in web, 1\.0\.0 to 1\.1\.0/u);
  });

  it('compares each project’s versions as a set, so a package declared twice is no false alarm', () => {
    const twice = (first: string, second: string, held?: 'here') => ({
      id: 'syn',
      installs: [
        { projectName: 'web', projectUri: WEB, version: first, ...(held ? { held } : {}) },
        { projectName: 'web', projectUri: WEB, version: second, ...(held ? { held } : {}) },
      ],
    });
    const moved = watchHeldVersions(
      [twice('1.0.0', '2.0.0', 'here')],
      (install) => install.version,
    );

    assert.equal(moved([twice('2.0.0', '1.0.0')]), undefined);
    assert.match(
      moved([twice('1.0.0', '2.1.0')]) ?? '',
      /syn in web, 1\.0\.0 and 2\.0\.0 to 1\.0\.0 and 2\.1\.0/u,
    );
  });

  it('does not watch what an explicit install chose, by the canonical name', () => {
    const moved = watchHeldVersions([at('1.0.0', 'here')], (install) => install.version, {
      canonical: (name) => name.toLowerCase(),
      explicit: { id: 'SERDE', projectUris: [WEB] },
    });

    assert.equal(moved([at('2.0.0')]), undefined);
  });

  it('says nothing when no held install moved, or the one that moved was not held', () => {
    assert.equal(
      watchHeldVersions([at('1.0.0', 'here')], (install) => install.version)([at('1.0.0')]),
      undefined,
    );
    assert.equal(
      watchHeldVersions([at('1.0.0')], (install) => install.version)([at('2.0.0')]),
      undefined,
    );
  });
});
