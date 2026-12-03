import assert from 'node:assert/strict';

import { ambiguousSectionsReason, manifestOverrideReason } from '../extension/changeGuards';

describe('manifestOverrideReason', () => {
  it('allows changes when COMPOSER is unset, empty or names composer.json itself', () => {
    for (const environment of [
      {},
      { COMPOSER: '' },
      { COMPOSER: '  ' },
      { COMPOSER: 'composer.json' },
      { COMPOSER: './composer.json' },
      { COMPOSER: '.\\composer.json' },
    ]) {
      assert.equal(
        manifestOverrideReason(environment, 'win32'),
        undefined,
        JSON.stringify(environment),
      );
    }
  });

  it('blocks changes when COMPOSER names another manifest, because Composer would write to it', () => {
    for (const value of [
      'composer-dev.json',
      'sub/composer.json',
      '/work/other/composer.json',
      'C:\\work\\composer.json',
    ]) {
      const reason = manifestOverrideReason({ COMPOSER: value }, 'linux');

      assert.match(reason ?? '', /COMPOSER environment variable/u, value);
      assert.ok(reason?.includes(value), value);
    }
  });

  it('reads the name the way each platform does', () => {
    assert.match(manifestOverrideReason({ Composer: 'other.json' }, 'win32') ?? '', /other\.json/u);
    assert.equal(manifestOverrideReason({ Composer: 'other.json' }, 'linux'), undefined);
  });
});

describe('ambiguousSectionsReason', () => {
  it('names the package and says what to do', () => {
    const reason = ambiguousSectionsReason('psr/log');

    assert.match(reason, /psr\/log/u);
    assert.match(reason, /both require and require-dev/u);
    assert.match(reason, /one section/u);
  });
});
