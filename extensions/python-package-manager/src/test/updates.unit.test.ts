import assert from 'node:assert/strict';

import type { Release, UpdateQuery } from '../extension/updates';
import { findUpdate, needsNewerPython, pythonFloor } from '../extension/updates';
import { parseVersion } from '../extension/versions';
import type { Version } from '../extension/versions';

const release = (version: string, overrides: Partial<Release> = {}): Release => ({
  version,
  wheel: true,
  yanked: false,
  ...overrides,
});

const RELEASES: readonly Release[] = [
  release('3.0.0', { requiresPython: '>=3.12' }),
  release('2.1.0rc1'),
  release('2.0.0', { requiresPython: '>=3.9' }),
  release('1.5.0', { wheel: false }),
  release('1.4.0', { yanked: true }),
  release('1.3.0'),
  release('1.2.0'),
  release('1.0.0'),
];

const query = (overrides: Partial<UpdateQuery>): UpdateQuery => ({
  baseline: '1.2.0',
  pinned: false,
  releases: RELEASES,
  ...overrides,
});
const pep = (text: string): { syntax: 'pep440'; text: string } => ({ syntax: 'pep440', text });
const floor = (text: string): Version => parseVersion(text) as Version;

describe('findUpdate', () => {
  it('offers the newest release newer than the baseline, and says it moves only the lock', () => {
    assert.deepEqual(findUpdate(query({ requirement: pep('>=1.0') })), {
      route: 'lock',
      version: '3.0.0',
    });
    assert.deepEqual(findUpdate(query({})), { route: 'lock', version: '3.0.0' });
  });

  it('never offers a yanked version, nor a pre-release unless asked for or already on one', () => {
    assert.equal(findUpdate(query({ releases: RELEASES.slice(4) }))?.version, '1.3.0');
    assert.equal(findUpdate(query({ baseline: '2.0.0', releases: RELEASES.slice(1) })), undefined);
    assert.equal(
      findUpdate(query({ baseline: '2.0.0', includePrerelease: true, releases: RELEASES.slice(1) }))
        ?.version,
      '2.1.0rc1',
    );
    assert.equal(
      findUpdate(query({ baseline: '2.0.0b1', releases: RELEASES.slice(1) }))?.version,
      '2.1.0rc1',
    );
    assert.equal(
      findUpdate(query({ baseline: '2.0.0.dev3', releases: [release('2.0.0.dev4')] }))?.version,
      '2.0.0.dev4',
    );
  });

  it('counts a post-release as a release, and compares spellings as versions', () => {
    assert.equal(
      findUpdate(query({ baseline: '1.0', releases: [release('1.0.post1'), release('1.0.0')] }))
        ?.version,
      '1.0.post1',
    );
    assert.equal(findUpdate(query({ baseline: '1.3', releases: RELEASES.slice(5) })), undefined);
  });

  it('holds back a version that needs a newer Python than the project declares, and says so', () => {
    assert.deepEqual(findUpdate(query({ requiresPython: pep('>=3.9') })), {
      heldBack: '3.0.0 needs Python >=3.12, and this project declares >=3.9.',
      route: 'lock',
      version: '2.0.0',
    });
    assert.deepEqual(
      findUpdate(query({ baseline: '2.0.0', requiresPython: { syntax: 'poetry', text: '^3.9' } })),
      { heldBack: '3.0.0 needs Python >=3.12, and this project declares ^3.9.' },
    );
    assert.equal(findUpdate(query({ requiresPython: pep('>=3.12') }))?.version, '3.0.0');
    // A project that declares none is not given one: nothing is held back on a guess.
    assert.equal(findUpdate(query({}))?.heldBack, undefined);
    assert.equal(findUpdate(query({ requiresPython: pep('<4') }))?.version, '3.0.0');
  });

  it('does not offer a uv project a version it would have to build', () => {
    const releases = RELEASES.slice(3);

    assert.deepEqual(findUpdate(query({ releases, tool: 'uv' })), {
      heldBack: '1.5.0 has no wheel, and uv is run without building, so it is not offered.',
      route: 'lock',
      version: '1.3.0',
    });
    assert.equal(findUpdate(query({ releases, tool: 'poetry' }))?.version, '1.5.0');
    assert.equal(findUpdate(query({ releases }))?.version, '1.5.0');
  });

  it('says an update is outside a range, where the lock can still go, and leaves the range alone', () => {
    assert.deepEqual(findUpdate(query({ requirement: pep('>=1.0,<2') })), {
      lockVersion: '1.5.0',
      note: '3.0.0 is outside >=1.0,<2: change the requirement in the file to take it. The lock can still move to 1.5.0 within it.',
      route: 'outside',
      version: '3.0.0',
    });
    assert.deepEqual(findUpdate(query({ baseline: '1.5.0', requirement: pep('~=1.2') })), {
      note: '3.0.0 is outside ~=1.2: change the requirement in the file to take it.',
      route: 'outside',
      version: '3.0.0',
    });
    assert.equal(
      findUpdate(query({ requirement: { syntax: 'poetry', text: '^1.0' } }))?.lockVersion,
      '1.5.0',
    );
    assert.equal(
      findUpdate(query({ requirement: { syntax: 'poetry', text: '^1.0 || ^2.0' } }))?.lockVersion,
      '2.0.0',
    );
  });

  it('replaces an exact pin with another, in either syntax', () => {
    assert.deepEqual(findUpdate(query({ pinned: true, requirement: pep('==1.2.0') })), {
      note: 'Replaces the pin: the requirement becomes ==3.0.0.',
      route: 'pin',
      version: '3.0.0',
    });
    assert.equal(
      findUpdate(query({ pinned: true, requirement: { syntax: 'poetry', text: '1.2.0' } }))?.route,
      'pin',
    );
  });

  it('says it cannot compare with a requirement it cannot read, and guesses nothing', () => {
    const answer = findUpdate(query({ requirement: pep('nonsense') }));

    assert.equal(answer?.route, 'unknown');
    assert.match(answer?.note ?? '', /Could not compare 3\.0\.0 with nonsense/u);
  });

  it('has nothing to say of a baseline that is not a version, or with nothing newer', () => {
    assert.equal(findUpdate(query({ baseline: 'latest' })), undefined);
    assert.equal(findUpdate(query({ baseline: '9.0' })), undefined);
    assert.equal(
      findUpdate(query({ releases: [release('not-a-version'), release('')] })),
      undefined,
    );
  });
});

describe('the Python a version needs, against the project’s own floor', () => {
  it('finds a project’s floor in either syntax, and none where it sets none', () => {
    const of = (syntax: 'pep440' | 'poetry', text: string): string | undefined => {
      const found = pythonFloor({ syntax, text });

      return found?.release.join('.');
    };

    assert.equal(of('pep440', '>=3.9,<4'), '3.9');
    assert.equal(of('pep440', '~=3.11'), '3.11');
    assert.equal(of('poetry', '^3.9'), '3.9');
    assert.equal(of('poetry', '>=3.8,<3.13'), '3.8');
    assert.equal(of('poetry', '^3.10 || ^2.7'), '2.7');
    assert.equal(of('poetry', '^3.10 || <3'), undefined);
    assert.equal(of('pep440', '<4'), undefined);
    assert.equal(of('pep440', 'nonsense'), undefined);
  });

  it('compares floors, and holds nothing back on what it cannot read', () => {
    assert.equal(needsNewerPython('>=3.12', floor('3.9')), true);
    assert.equal(needsNewerPython('>=3.9', floor('3.9')), false);
    assert.equal(needsNewerPython('>=3.8,!=3.9.*', floor('3.9')), false);
    assert.equal(needsNewerPython('<4', floor('3.9')), undefined);
    assert.equal(needsNewerPython('nonsense', floor('3.9')), undefined);
    assert.equal(needsNewerPython(undefined, floor('3.9')), undefined);
  });
});
