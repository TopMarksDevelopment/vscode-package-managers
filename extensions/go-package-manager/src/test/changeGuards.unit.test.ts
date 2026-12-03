import assert from 'node:assert/strict';

import type { DependencyReference, LockStatus } from '../shared/model';
import {
  canCreateLock,
  installBlockReason,
  projectBlockReason,
  removeBlockReason,
} from '../extension/changeGuards';

const READ: LockStatus = { kind: 'read', relativePath: 'go.sum' };
const NONE: LockStatus = { kind: 'none' };

const project = (
  lock: LockStatus,
  extra: { indirectCount?: number; packages?: number; vendored?: boolean } = {},
) => ({
  indirectCount: extra.indirectCount ?? 0,
  lock,
  packages: Array.from({ length: extra.packages ?? 1 }, () => ({})),
  vendored: extra.vendored ?? false,
});

const requirement = (extra: Partial<DependencyReference> = {}): DependencyReference => ({
  baseline: 'v1.0.0',
  checksum: 'recorded',
  line: 3,
  path: 'example.test/a',
  pseudo: false,
  ...extra,
});

describe('projectBlockReason', () => {
  it('lets a project with hashes be changed', () => {
    assert.equal(projectBlockReason(project(READ)), undefined);
  });

  it('refuses a project with requirements and no go.sum, and says how to get one', () => {
    for (const shape of [{ packages: 2 }, { indirectCount: 3, packages: 0 }]) {
      const reason = projectBlockReason(project(NONE, shape));

      assert.match(reason ?? '', /No go\.sum/u);
      assert.match(reason ?? '', /Create go\.sum/u);
    }
  });

  it('needs no go.sum where there is nothing yet to check: the first Install creates it', () => {
    assert.equal(projectBlockReason(project(NONE, { packages: 0 })), undefined);
  });

  it('refuses a vendored project first, whatever else is true', () => {
    assert.match(projectBlockReason(project(READ, { vendored: true })) ?? '', /vendor/u);
    assert.match(projectBlockReason(project(NONE, { vendored: true })) ?? '', /vendor/u);
  });

  it('refuses a go.sum that cannot be read, because the result could not be checked', () => {
    const reason = projectBlockReason(
      project({ kind: 'unread', reason: 'it is too large', relativePath: 'go.sum' }),
    );

    assert.match(reason ?? '', /go\.sum could not be read \(it is too large\)/u);
  });
});

describe('canCreateLock', () => {
  it('offers Create go.sum only where the missing file is the reason and the project can have one', () => {
    assert.equal(canCreateLock(project(NONE)), true);
    assert.equal(canCreateLock(project(NONE, { indirectCount: 2, packages: 0 })), true);
    assert.equal(canCreateLock(project(NONE, { packages: 0 })), false);
    assert.equal(canCreateLock(project(NONE, { vendored: true })), false);
    assert.equal(canCreateLock(project(READ)), false);
    assert.equal(
      canCreateLock(project({ kind: 'unread', reason: 'x', relativePath: 'go.sum' })),
      false,
      'a go.sum that exists is never replaced or added to',
    );
  });
});

describe('installBlockReason and removeBlockReason', () => {
  it('give the project’s reason first, then that a replace makes the change mean nothing', () => {
    const blocked = project(NONE);

    assert.match(installBlockReason(blocked, requirement()) ?? '', /No go\.sum/u);
    assert.equal(installBlockReason(project(READ), requirement()), undefined);

    for (const replaced of ['folder', 'module'] as const) {
      const reason = installBlockReason(project(READ), requirement({ replaced }));

      assert.match(reason ?? '', /replace/u);
      assert.match(removeBlockReason(project(READ), requirement({ replaced })) ?? '', /replace/u);
    }
  });

  it('lets a requirement be removed with no go.sum, since removing edits go.mod and downloads nothing', () => {
    assert.equal(removeBlockReason(project(NONE), requirement()), undefined);
    assert.equal(removeBlockReason(project(NONE, { packages: 3 }), undefined), undefined);
    assert.match(
      removeBlockReason(project(READ, { vendored: true }), requirement()) ?? '',
      /vendor/u,
    );
  });
});
