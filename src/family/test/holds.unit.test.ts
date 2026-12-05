import assert from 'node:assert/strict';

import type { HoldStorage } from '../extension/holds';
import { HOLDS_KEY, HoldStore, MAX_HOLDS } from '../extension/holds';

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
});
