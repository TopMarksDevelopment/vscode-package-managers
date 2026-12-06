import assert from 'node:assert/strict';

import { canConsolidate, consolidationBlock, isOffTarget } from '../shared/consolidation';
import type { PackageInstall } from '../shared/model';

function install(overrides: Partial<PackageInstall> = {}): PackageInstall {
  return {
    declaredVersion: '1.0.0',
    kind: 'runtime',
    projectName: 'web',
    projectUri: 'file:///web/package.json',
    range: '^1.0.0',
    vulnerabilities: [],
    ...overrides,
  };
}

describe('consolidation rule', () => {
  it('moves an install off the target that nothing blocks', () => {
    assert.equal(isOffTarget(install(), '1.2.0'), true);
    assert.equal(canConsolidate(install(), '1.2.0'), true);
  });

  it('does not move an install already on the target, or with no target', () => {
    assert.equal(canConsolidate(install({ declaredVersion: '1.2.0' }), '1.2.0'), false);
    assert.equal(canConsolidate(install(), undefined), false);
    assert.equal(isOffTarget(install(), undefined), false);
  });

  it('does not move a peer dependency or a blocked install', () => {
    assert.equal(canConsolidate(install({ kind: 'peer' }), '1.2.0'), false);
    assert.equal(canConsolidate(install({ updateBlockedReason: 'Linked.' }), '1.2.0'), false);
  });

  it('says why nothing can move only when something is off the target', () => {
    assert.equal(consolidationBlock([install()], '1.2.0'), undefined);
    assert.equal(consolidationBlock([install({ declaredVersion: '1.2.0' })], '1.2.0'), undefined);
    assert.equal(
      consolidationBlock(
        [install({ declaredVersion: '1.2.0' }), install({ updateBlockedReason: 'Linked.' })],
        '1.2.0',
      ),
      'Linked.',
    );
    assert.equal(
      consolidationBlock([install({ kind: 'peer' })], '1.2.0'),
      'Peer dependencies are edited in package.json.',
    );
    assert.equal(
      consolidationBlock([install({ updateBlockedReason: 'Linked.' }), install()], '1.2.0'),
      undefined,
      'one movable install is enough',
    );
  });

  it('does not move an install whose engine is below the target, and says why', () => {
    const capped = install({
      consolidateBlockedReason:
        '@types/vscode 1.120.0 needs VS Code 1.120; engines.vscode in old allows 1.116.',
    });

    assert.equal(canConsolidate(capped, '1.120.0'), false);
    assert.equal(
      consolidationBlock([capped], '1.120.0'),
      '@types/vscode 1.120.0 needs VS Code 1.120; engines.vscode in old allows 1.116.',
    );
  });
});
