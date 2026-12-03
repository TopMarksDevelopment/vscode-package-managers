import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import {
  firstLine,
  heldByPartialUpdate,
  readableLines,
  redactCredentials,
  stripAnsi,
  summarizeFailure,
  withoutPhpDeprecations,
} from '../extension/commandOutput';

const ESC = String.fromCharCode(27);

describe('stripAnsi', () => {
  it('removes colour codes and keeps the text', () => {
    assert.equal(
      stripAnsi(`${ESC}[32mComposer${ESC}[39m version ${ESC}[33m2.8.1${ESC}[39m`),
      'Composer version 2.8.1',
    );
  });
});

describe('firstLine', () => {
  it('is the first line with something on it, shortened to fit a sentence', () => {
    assert.equal(firstLine('\r\n  \n  hello  \nworld'), 'hello');
    assert.equal(firstLine(''), '');
    assert.equal(firstLine('x'.repeat(300)).length, 200);
    assert.ok(firstLine('x'.repeat(300)).endsWith('…'));
  });
});

describe('redactCredentials', () => {
  it('hides what sits before the @ of a URL, whatever the scheme', () => {
    assert.equal(
      redactCredentials('Downloading https://user:s3cret@repo.example.test/a.zip and git@host:x'),
      'Downloading https://***@repo.example.test/a.zip and git@host:x',
    );
    assert.equal(
      redactCredentials('ssh://deploy:t0ken@git.example.test/x.git http://tok@localhost/y'),
      'ssh://***@git.example.test/x.git http://***@localhost/y',
    );
  });

  it('leaves a URL without credentials, and ordinary text, alone', () => {
    const text = 'Loading https://repo.packagist.org/p2/psr/log.json for a@b.test';

    assert.equal(redactCredentials(text), text);
  });

  it('handles several URLs on one line and a credential with an escaped @', () => {
    assert.equal(
      redactCredentials('https://a:b@x.test https://c:d%40e@y.test/z'),
      'https://***@x.test https://***@y.test/z',
    );
  });
});

describe('summarizeFailure', () => {
  const REFUSAL = [
    "Composer could not detect the root package (acme/app) version, defaulting to '1.0.0'.",
    './composer.json has been updated',
    'Running composer update acme/one',
    'Loading composer repositories with package information',
    'Updating dependencies',
    'Your requirements could not be resolved to an installable set of packages.',
    '',
    '  Problem 1',
    '    - Root composer.json requires acme/one ^9.0.0, found acme/one[1.0.0, 2.0.0] but it does not match the constraint.',
    '',
    'Use the option --with-all-dependencies (-W) to allow upgrades, downgrades and removals for packages currently locked to specific versions.',
    '',
    'Installation failed, reverting ./composer.json and ./composer.lock to their original content.',
  ].join('\n');

  it("quotes Composer's own explanation, from the headline of the problem on", () => {
    const summary = summarizeFailure(REFUSAL);

    assert.match(summary, /^Your requirements could not be resolved/u);
    assert.match(summary, /Problem 1/u);
    assert.match(summary, /found acme\/one\[1\.0\.0, 2\.0\.0\]/u);
    assert.match(summary, /Installation failed, reverting/u);
    assert.doesNotMatch(summary, /Loading composer repositories/u);
    assert.doesNotMatch(summary, /\n\n/u);
  });

  it('keeps the last lines when there is no problem list', () => {
    const output = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n');

    assert.equal(summarizeFailure(output), 'line 15\nline 16\nline 17\nline 18\nline 19\nline 20');
  });

  it('is short, plain and without credentials', () => {
    const summary = summarizeFailure(
      `${ESC}[31mProblem 1${ESC}[39m\nfailed to download https://u:p@repo.test/x.zip\n${'y'.repeat(2000)}`,
    );

    assert.ok(summary.length <= 800);
    assert.doesNotMatch(summary, /u:p@/u);
    assert.ok(!summary.includes(ESC));
  });

  it('says nothing for output that has nothing in it', () => {
    assert.equal(summarizeFailure(' \n\r\n'), '');
  });
});

describe('readableLines', () => {
  // A notification collapses line breaks, so each line has to read as a sentence of its own.
  it('turns the lines of an explanation into sentences that survive a collapsed line break', () => {
    assert.equal(
      readableLines(
        [
          'Your requirements could not be resolved to an installable set of packages.',
          '  Problem 1',
          '    - Root composer.json requires acme/one ^2.0.0 -> satisfiable by acme/one[2.0.0].',
          '    - acme/one 2.0.0 requires acme/dep ^2.0 -> found acme/dep[2.0.0] but it is fixed.',
        ].join('\n'),
      ),
      'Your requirements could not be resolved to an installable set of packages. Problem 1: ' +
        'Root composer.json requires acme/one ^2.0.0 -> satisfiable by acme/one[2.0.0]. ' +
        'acme/one 2.0.0 requires acme/dep ^2.0 -> found acme/dep[2.0.0] but it is fixed.',
    );
  });

  it('ends a line that has no punctuation of its own, and keeps one that has', () => {
    assert.equal(
      readableLines('first line\nsecond line!\nthird:\n'),
      'first line. second line! third:',
    );
  });

  it('is empty for nothing', () => {
    assert.equal(readableLines(''), '');
  });
});

describe('heldByPartialUpdate', () => {
  it("recognises Composer's refusal to move a package that a partial update holds", () => {
    assert.equal(
      heldByPartialUpdate(
        '    - acme/one 2.0.0 requires acme/dep ^2.0 -> found acme/dep[2.0.0] but the package is fixed to 1.0.0 (lock file version) by a partial update and that version does not match.',
      ),
      true,
    );
    assert.equal(
      heldByPartialUpdate('"guzzlehttp/promises" is "fixed to 1.5.3 by a partial update"'),
      true,
    );
  });

  it('reads a line in time that does not grow with the length of the line', () => {
    // Composer repeats names and constraints from the composer.json it was run in.
    assertFast('repeated phrase', () =>
      assert.equal(heldByPartialUpdate('fixed to '.repeat(30_000)), false),
    );
    assertFast('repeated phrase then the refusal', () =>
      assert.equal(heldByPartialUpdate(`${'fixed to '.repeat(30_000)}by a partial update`), true),
    );
  });

  it('needs the phrases as words on one line, as the pattern did', () => {
    assert.equal(heldByPartialUpdate('unfixed to 1.0 by a partial update'), false);
    assert.equal(heldByPartialUpdate('fixed to 1.0 nearby a partial update'), false);
    assert.equal(heldByPartialUpdate('fixed to 1.0 by a partial updates'), false);
    assert.equal(heldByPartialUpdate('fixed to 1.0\nby a partial update'), false);
    assert.equal(heldByPartialUpdate('fixed to by a partial update'), true);
  });

  it('is false for any other refusal, so the offer is never made for a different problem', () => {
    assert.equal(
      heldByPartialUpdate(
        'Root composer.json requires acme/one ^9.0.0, found acme/one[1.0.0, 2.0.0] but it does not match the constraint.',
      ),
      false,
    );
    assert.equal(heldByPartialUpdate(''), false);
  });
});

describe('summarizeFailure and the address of a repository', () => {
  it('says a repository by its host, whatever its address held after the host', () => {
    const output = [
      'Problem 1',
      '  - Root composer.json requires acme/one, it could not be found in any version',
      '[Composer\\Downloader\\TransportException] The "https://repo.test/t0k3n/packages.json?access_token=s3cret" file could not be downloaded (HTTP/2 401)',
    ].join('\n');
    const summary = summarizeFailure(output);

    assert.match(summary, /"repo\.test" file could not be downloaded/u);
    assert.doesNotMatch(summary, /t0k3n|s3cret|access_token/u);
  });
});

/**
 * Composer 2.7 on PHP 8.4 and later prints deprecation notices of its own code on every run, in
 * Composer's format and in PHP's two. They are not what went wrong, so nothing that picks a line
 * of the output to say why may pick one.
 */
const NOTICES = [
  'Deprecation Notice: Constant E_STRICT is deprecated since 8.4 in phar:///usr/local/bin/composer/vendor/composer/pcre/src/Silencer.php:36',
  'Deprecation Notice: The predefined locally scoped $http_response_header variable is deprecated since 8.5 in phar:///usr/local/bin/composer/src/Composer/Util/Http/FileGetContents.php:55',
  'PHP Deprecated:  Constant E_STRICT is deprecated in /x/Silencer.php on line 36',
  'Deprecated: Constant E_STRICT is deprecated in /x/Silencer.php on line 36',
];

describe('withoutPhpDeprecations', () => {
  it('drops the deprecation notices PHP and Composer print, and nothing else', () => {
    const output = [
      NOTICES[0],
      'Composer version 2.7.9 2024-09-04',
      NOTICES[1],
      NOTICES[2],
      NOTICES[3],
    ].join('\n');

    assert.equal(withoutPhpDeprecations(output), 'Composer version 2.7.9 2024-09-04');
    assert.equal(
      withoutPhpDeprecations('Warning: The lock file is not up to date\r\nNotice: x'),
      'Warning: The lock file is not up to date\nNotice: x',
    );
  });
});

describe('summarizeFailure when PHP prints deprecation notices', () => {
  it('says what Composer refused, not the notices printed around it', () => {
    const output = [
      NOTICES[0],
      'Installation failed, reverting ./composer.json and ./composer.lock to their original content.',
      '  [RuntimeException]',
      '  Could not delete the lock file.',
      NOTICES[1],
      NOTICES[2],
      NOTICES[3],
      NOTICES[0],
      NOTICES[1],
      NOTICES[3],
    ].join('\n');
    const summary = summarizeFailure(output);

    assert.match(summary, /Could not delete the lock file/u);
    assert.doesNotMatch(summary, /Deprecat/u);
  });

  it('keeps the notices when they are all there is, rather than saying nothing', () => {
    assert.match(summarizeFailure(NOTICES[0] ?? ''), /E_STRICT/u);
  });

  it('is unchanged where Composer printed a Problem', () => {
    const output = [
      NOTICES[0],
      'Problem 1',
      '  - Root composer.json requires acme/one ^9.0',
      NOTICES[1],
    ].join('\n');

    assert.equal(
      summarizeFailure(output),
      'Problem 1\n  - Root composer.json requires acme/one ^9.0',
    );
  });
});
