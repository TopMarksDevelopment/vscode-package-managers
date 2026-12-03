import assert from 'node:assert/strict';

import { findUpdate, sameVersion, updateNote, updateRoute } from '../extension/updates';

const releases = (...versions: string[]): { version: string }[] =>
  versions.map((version) => ({ version }));

describe('findUpdate', () => {
  it('offers the highest newer stable release, whichever order Packagist served them in', () => {
    assert.equal(
      findUpdate('3.5.0', releases('3.12.1', '3.5.0', '3.13.0', '3.9.0'), false),
      '3.13.0',
    );
  });

  it('offers a new major as readily as a minor, because the constraint is a separate matter', () => {
    assert.equal(findUpdate('3.12.1', releases('4.0.0', '3.12.1', '3.12.0'), false), '4.0.0');
  });

  it('offers nothing when the baseline is already the newest', () => {
    assert.equal(findUpdate('3.12.1', releases('3.12.1', '3.12.0', '2.0.0'), false), undefined);
    assert.equal(findUpdate('3.12.1', [], false), undefined);
  });

  it('compares versions rather than text, so v prefixes and four parts do not mislead', () => {
    assert.equal(findUpdate('v1.9.0', releases('v1.10.0', 'v1.9.0'), false), 'v1.10.0');
    assert.equal(findUpdate('1.2.3', releases('1.2.3.1', '1.2.3'), false), '1.2.3.1');
    assert.equal(findUpdate('1.2.3', releases('v1.2.3'), false), undefined);
  });

  it('keeps pre-releases back unless asked for, or unless the baseline is one', () => {
    const published = releases('4.0.0-beta1', '3.12.1', '3.13.0-RC1');

    assert.equal(findUpdate('3.12.1', published, false), undefined);
    assert.equal(findUpdate('3.12.1', published, true), '4.0.0-beta1');
    assert.equal(findUpdate('3.13.0-beta1', published, false), '4.0.0-beta1');
  });

  it('counts a patch release as stable', () => {
    assert.equal(findUpdate('1.0.0', releases('1.0.0-p1', '1.0.0'), false), '1.0.0-p1');
  });

  it('never offers a dev branch, and ignores text that is not a version', () => {
    assert.equal(
      findUpdate('1.0.0', releases('dev-main', '2.x-dev', '1.0.0-dev', 'master', '1.0.0'), true),
      undefined,
    );
    assert.equal(findUpdate('1.0.0', releases('dev-main', '1.1.0'), true), '1.1.0');
  });

  it('offers nothing when the baseline itself is not a release', () => {
    assert.equal(findUpdate('dev-main', releases('1.0.0'), false), undefined);
  });
});

describe('updateRoute', () => {
  it('moves the lock alone when the update fits the declared constraint', () => {
    assert.equal(updateRoute('^3.5', '3.13.0', '3.12.1'), 'lock');
    assert.equal(updateRoute('^1.0 || ^2.0 || ^3.0', '3.0.2', '3.0.1'), 'lock');
    assert.equal(updateRoute('~1.2', 'v1.9.0', '1.2.3'), 'lock');
  });

  it('needs a new constraint when the constraint excludes the update', () => {
    assert.equal(updateRoute('^3.5', '4.0.0', '3.12.1'), 'constraint');
    assert.equal(updateRoute('~1.2.3', '1.3.0', '1.2.3'), 'constraint');
  });

  it('needs a new constraint to reach a pre-release, which Composer locks only when one names it', () => {
    assert.equal(updateRoute('^3.5', '3.13.0-RC1', '3.12.1'), 'constraint');
    assert.equal(updateRoute('^3.5', '3.13.0-beta2', '3.12.1'), 'constraint');
  });

  it('moves the lock between pre-releases, because the manifest already allows one', () => {
    assert.equal(updateRoute('^3.13.0-RC1', '3.13.0-RC2', '3.13.0-RC1'), 'lock');
  });

  it('says it cannot tell, rather than guessing either way', () => {
    for (const constraint of ['^1.0@beta', 'dev-main', '^1.0 as 2.0']) {
      assert.equal(updateRoute(constraint, '2.0.0', '1.0.0'), 'unknown', constraint);
    }
  });
});

describe('sameVersion', () => {
  it('compares versions rather than text', () => {
    assert.equal(sameVersion('v1.2.3', '1.2.3'), true);
    assert.equal(sameVersion('1.2', '1.2.0.0'), true);
    assert.equal(sameVersion('1.0.0-RC1', '1.0.0-rc1'), true);
    assert.equal(sameVersion('1.2.3', '1.2.4'), false);
    assert.equal(sameVersion('1.0.0', '1.0.0-RC1'), false);
  });

  it('falls back to the text for what is not a release', () => {
    assert.equal(sameVersion('dev-main', 'dev-main'), true);
    assert.equal(sameVersion('dev-main', 'dev-next'), false);
  });
});

describe('updateNote', () => {
  it('says nothing when the update fits the declared constraint', () => {
    assert.equal(updateNote('^3.5', '3.13.0', '3.12.1'), undefined);
    assert.equal(updateNote('^1.0 || ^2.0 || ^3.0', '3.0.2', '3.0.1'), undefined);
  });

  it('says the update needs a new constraint when the constraint excludes it', () => {
    assert.equal(
      updateNote('^3.5', '4.0.0', '3.12.1'),
      'Needs a new constraint: 4.0.0 is outside ^3.5.',
    );
    assert.equal(
      updateNote('~1.2.3', '1.3.0', '1.2.3'),
      'Needs a new constraint: 1.3.0 is outside ~1.2.3.',
    );
    assert.equal(
      updateNote('^3.5', 'v4.0.0', '3.12.1'),
      'Needs a new constraint: v4.0.0 is outside ^3.5.',
    );
  });

  it('judges a pre-release against the constraint the same way', () => {
    assert.match(updateNote('^3.5', '4.0.0-beta1', '3.12.1') ?? '', /^Needs a new constraint/u);
  });

  it('says a pre-release inside the range still needs one, and why', () => {
    assert.equal(
      updateNote('^3.5', '3.13.0-RC1', '3.12.1'),
      'Needs a new constraint: Composer locks a pre-release such as 3.13.0-RC1 only when the constraint names one.',
    );
  });

  it('admits when it cannot tell, rather than guessing either way', () => {
    for (const constraint of ['^1.0@beta', 'dev-main', '^1.0 as 2.0']) {
      assert.match(
        updateNote(constraint, '2.0.0', '1.0.0') ?? '',
        /^Could not compare 2\.0\.0 with .*, so it may need a new constraint\.$/u,
        constraint,
      );
    }
  });
});
