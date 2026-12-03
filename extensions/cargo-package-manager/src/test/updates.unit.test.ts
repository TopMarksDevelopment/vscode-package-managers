import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { parseIndexFile } from '../extension/cratesIo';
import type { Release } from '../extension/updates';
import { findUpdate } from '../extension/updates';

const CAPTURED = path.join(__dirname, 'fixtures', 'crates-io');
/** The real index file of a crate, as crates.io served it on 2026-10-28, reduced to what updates read. */
const releasesOf = (name: string): Release[] =>
  parseIndexFile(readFileSync(path.join(CAPTURED, `index-${name}`), 'utf8'), name).map((entry) => ({
    version: entry.version,
    yanked: entry.yanked,
    ...(entry.rustVersion ? { rustVersion: entry.rustVersion } : {}),
  }));

const release = (version: string, extra: Partial<Release> = {}): Release => ({
  version,
  yanked: false,
  ...extra,
});

describe('findUpdate, against the captured index', () => {
  const serde = releasesOf('serde');
  const rand = releasesOf('rand');

  it('finds the newest release, and says the lock can move when the requirement allows it', () => {
    assert.deepEqual(findUpdate({ baseline: '1.0.95', releases: serde, requirement: '1' }), {
      route: 'lock',
      version: '1.0.229',
    });
  });

  it('says a new requirement is needed when the newest is outside it, and where the lock can still go', () => {
    const update = findUpdate({ baseline: '0.9.15', releases: serde, requirement: '0.9' });

    assert.equal(update?.route, 'requirement');
    assert.equal(update?.version, '1.0.229');
    assert.equal(update?.lockVersion, undefined);

    const behind = findUpdate({ baseline: '1.0.100', releases: serde, requirement: '1.0.100' });

    assert.equal(behind?.route, 'lock');
  });

  it('never offers a yanked version, and offers nothing when the baseline is the newest', () => {
    const yanked = new Set<string>(
      serde.filter((entry) => entry.yanked).map((entry) => entry.version),
    );

    assert.ok(yanked.size > 0);
    assert.equal(findUpdate({ baseline: '1.0.229', releases: serde, requirement: '1' }), undefined);

    for (const baseline of ['1.0.30', '1.0.94']) {
      const update = findUpdate({ baseline, releases: serde, requirement: '1' });

      assert.ok(update?.version && !yanked.has(update.version), baseline);
    }
  });

  it('offers a pre-release only when asked for or when the baseline is one', () => {
    const releases = [release('1.0.0'), release('1.1.0-rc.1'), release('1.1.0-rc.2')];

    assert.equal(findUpdate({ baseline: '1.0.0', releases, requirement: '1' }), undefined);
    assert.equal(
      findUpdate({ baseline: '1.0.0', includePrerelease: true, releases, requirement: '1' })
        ?.version,
      '1.1.0-rc.2',
    );
    assert.equal(
      findUpdate({ baseline: '1.1.0-rc.1', releases, requirement: '1.1.0-rc.1' })?.version,
      '1.1.0-rc.2',
    );
  });

  it('needs a new requirement for a pre-release the requirement does not name, as Cargo locks none', () => {
    const releases = [release('1.0.0'), release('1.1.0-rc.1')];
    const update = findUpdate({
      baseline: '1.0.0',
      includePrerelease: true,
      releases,
      requirement: '1',
    });

    assert.equal(update?.route, 'requirement');
    assert.match(update?.note ?? '', /1\.1\.0-rc\.1 is outside 1/u);
  });

  it('offers the newest version the project’s rust-version allows, and says what it left out', () => {
    // Real rand: 0.10.3 declares rust-version 1.85, and 0.9.x needs less.
    const fits = findUpdate({
      baseline: '0.8.5',
      releases: rand,
      requirement: '0',
      rustVersion: '1.70',
    });
    const latest = rand.at(-1)?.version ?? '';

    assert.ok(fits, 'something fits');
    assert.notEqual(fits.version, latest);
    assert.match(
      fits.heldBack ?? '',
      new RegExp(`${latest.replaceAll('.', '\\.')} needs Rust 1\\.85`, 'u'),
    );
  });

  it('offers nothing, and says why, when every newer version needs a newer Rust', () => {
    const releases = [
      release('1.0.0', { rustVersion: '1.60' }),
      release('1.1.0', { rustVersion: '1.99' }),
    ];
    const update = findUpdate({
      baseline: '1.0.0',
      releases,
      requirement: '1',
      rustVersion: '1.85',
    });

    assert.equal(update?.version, undefined);
    assert.match(
      update?.heldBack ?? '',
      /1\.1\.0 needs Rust 1\.99, and this project declares 1\.85/u,
    );
  });

  it('does not guess a Rust for a project that declares none', () => {
    const releases = [release('1.0.0'), release('1.1.0', { rustVersion: '1.99' })];

    assert.equal(findUpdate({ baseline: '1.0.0', releases, requirement: '1' })?.version, '1.1.0');
  });

  it('reads a requirement it cannot as unknown, which is never offered to a bulk update', () => {
    const update = findUpdate({
      baseline: '1.0.0',
      releases: [release('1.0.0'), release('1.1.0')],
      requirement: 'banana',
    });

    assert.equal(update?.route, 'unknown');
    assert.match(update?.note ?? '', /Could not compare 1\.1\.0 with banana/u);
  });

  it('has nothing to compare for a baseline that is not a version, and none for a requirement it lacks', () => {
    assert.equal(findUpdate({ baseline: 'nope', releases: serde, requirement: '1' }), undefined);
    assert.equal(findUpdate({ baseline: '1.0.0', releases: [release('1.1.0')] })?.route, 'unknown');
  });

  it('reads a very long list of releases in time that grows with it', () => {
    const many = Array.from({ length: 50_000 }, (_, index) => release(`1.0.${String(index)}`));
    const start = performance.now();

    findUpdate({ baseline: '1.0.1', releases: many, requirement: '1' });

    assert.ok(performance.now() - start < 1000);
  });
});
