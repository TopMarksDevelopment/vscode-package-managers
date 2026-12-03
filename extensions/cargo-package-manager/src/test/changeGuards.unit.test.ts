import assert from 'node:assert/strict';

import {
  projectBlockReason,
  removeBlockReason,
  requirementBlockReason,
} from '../extension/changeGuards';
import type { DependencyReference, LockStatus } from '../shared/model';

const reference = (extra: Partial<DependencyReference> = {}): DependencyReference => ({
  inherited: false,
  key: 'serde',
  kind: 'runtime',
  name: 'serde',
  optional: false,
  requirement: '1',
  source: 'registry',
  ...extra,
});
const read: LockStatus = { kind: 'read', relativePath: 'Cargo.lock', version: 4 };

describe('projectBlockReason', () => {
  it('lets a package with a readable lock be changed', () => {
    assert.equal(projectBlockReason({ lock: read, virtual: false }), undefined);
  });

  it('refuses a project with no Cargo.lock, because every Cargo command would create one', () => {
    const reason = projectBlockReason({ lock: { kind: 'none' }, virtual: false });

    assert.match(reason ?? '', /No Cargo\.lock/u);
    assert.match(reason ?? '', /would create one/u);
    assert.match(reason ?? '', /Create Cargo\.lock/u);
    assert.match(reason ?? '', /cargo generate-lockfile/u);
  });

  it('refuses a lock it could not read, since the result could not be checked', () => {
    const reason = projectBlockReason({
      lock: { kind: 'unread', reason: 'version 9 is newer', relativePath: 'Cargo.lock' },
      virtual: false,
    });

    assert.match(reason ?? '', /Cargo\.lock could not be read/u);
    assert.match(reason ?? '', /version 9 is newer/u);
  });

  it('refuses a virtual workspace root, which has no package to add to', () => {
    assert.match(projectBlockReason({ lock: read, virtual: true }) ?? '', /no package/u);
  });
});

describe('requirementBlockReason', () => {
  it('allows a plain registry dependency', () => {
    assert.equal(requirementBlockReason(reference()), undefined);
    assert.equal(requirementBlockReason(reference({ kind: 'development' })), undefined);
  });

  it('refuses what Cargo would change somewhere else or in more than the version', () => {
    const cases: [Partial<DependencyReference>, RegExp][] = [
      [{ target: '--config=x' }, /\[target\.…\] table whose name/u],
      [{ target: 'cfg(unix)\n[x]' }, /\[target\.…\] table whose name/u],
      [{ target: "cfg(target_os = 'linux')" }, /\[target\.…\] table whose name/u],
      [{ target: 'cfg(unix);x' }, /\[target\.…\] table whose name/u],
      [{ key: '-logger', name: 'log' }, /Renamed here to a key/u],
      [{ key: 'log.ger', name: 'log' }, /Renamed here to a key/u],
      [{ optional: true }, /optional.*"dep:serde".*feature/su],
      [{ source: 'path' }, /path or git/u],
      [{ source: 'git' }, /path or git/u],
      [{ skippedReason: 'From the registry `private`.' }, /private/u],
      [{ registry: 'private' }, /From the registry `private`.*default registry/su],
    ];

    for (const [extra, pattern] of cases) {
      assert.match(requirementBlockReason(reference(extra)) ?? '', pattern, JSON.stringify(extra));
    }
  });
});

describe('requirementBlockReason, for what Cargo is told where to find', () => {
  it('allows a target table, a renamed key and a feature-named optional one it can pass on', () => {
    for (const extra of [
      { target: 'cfg(windows)' },
      { target: 'cfg(target_os = "linux")' },
      { target: 'cfg(all(unix, not(target_arch = "x86")))' },
      { target: 'x86_64-unknown-linux-gnu' },
      { key: 'logger', name: 'log' },
      { featureNamed: true as const, optional: true },
      { featureNamed: true as const, key: 'lg', name: 'log', optional: true, target: 'cfg(unix)' },
    ]) {
      assert.equal(requirementBlockReason(reference(extra)), undefined, JSON.stringify(extra));
    }
  });
});

describe('requirementBlockReason, for [workspace.dependencies]', () => {
  it('allows the workspace’s own entry and an inherited one, which the manager’s editor changes', () => {
    for (const extra of [
      { kind: 'workspace' as const },
      { inherited: true },
      { inherited: true, target: 'cfg(unix)' },
      { inherited: true, optional: true },
      { kind: 'workspace' as const, key: 'ser', name: 'serde' },
      { inherited: true, registry: 'private' },
    ]) {
      assert.equal(requirementBlockReason(reference(extra)), undefined, JSON.stringify(extra));
    }
  });

  it('refuses an entry with no release to choose, one not looked up, and one with no requirement', () => {
    const cases: [Partial<DependencyReference>, RegExp][] = [
      [{ kind: 'workspace', source: 'path' }, /\[workspace\.dependencies\].*path or git/su],
      [{ inherited: true, source: 'git' }, /path or git/u],
      [{ inherited: true, skippedReason: 'Its index is a Git repository.' }, /Git repository/u],
    ];

    for (const [extra, pattern] of cases) {
      assert.match(requirementBlockReason(reference(extra)) ?? '', pattern, JSON.stringify(extra));
    }

    assert.match(
      requirementBlockReason({
        inherited: false,
        key: 'serde',
        kind: 'workspace',
        name: 'serde',
        optional: false,
        source: 'registry',
      }) ?? '',
      /without a version requirement/u,
    );
  });
});

describe('removeBlockReason', () => {
  it('allows a dependency in any section, an inherited one and a renamed one', () => {
    for (const extra of [
      {},
      { kind: 'development' as const },
      { kind: 'build' as const },
      { inherited: true },
      { key: 'logger', name: 'log' },
      { source: 'path' as const },
      { optional: true },
    ]) {
      assert.equal(removeBlockReason(reference(extra)), undefined, JSON.stringify(extra));
    }
  });

  it('refuses an entry of [workspace.dependencies], a target table and a key it cannot pass on', () => {
    assert.match(
      removeBlockReason(reference({ kind: 'workspace' })) ?? '',
      /workspace\.dependencies/u,
    );
    assert.equal(removeBlockReason(reference({ target: 'cfg(unix)' })), undefined);
    assert.match(removeBlockReason(reference({ target: '-cfg(unix)' })) ?? '', /\[target\./u);
    assert.match(removeBlockReason(reference({ key: '--git' })) ?? '', /key/u);
  });
});
