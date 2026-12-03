import assert from 'node:assert/strict';

import { assertComposerDidNotSay, assertComposerSaid, composerSaid } from './support/composerSaid';

// What a real-Composer test prints when it fails reaches a CI log. On a runner whose global
// auth.json holds the job's GitHub token, Composer quotes that token in an error of its own, which
// no "token: value" pattern catches.
describe('what a real-Composer test prints of Composer’s output', () => {
  it('hides a GitHub token that Composer quotes in an error', () => {
    const said = composerSaid(
      'In BaseIO.php line 140:\n  Your github oauth token for github.com contains invalid characters: "ghs_PLANTEDS3CR3T0123456789abcdef"\n',
    );

    assert.doesNotMatch(said, /PLANTED/u);
    assert.match(said, /contains invalid characters/u);
  });

  it('hides the whole of a token Composer wrapped onto the lines after it', () => {
    const said = composerSaid(
      '  Your github oauth token for github.com contains invalid characters: "ghs_PLANTED  \n  S3CR3TPART2  \n  S3CR3TPART3"  \n\nconfig [-g|--global]',
    );

    assert.doesNotMatch(said, /PLANTED|S3CR3T/u);
    assert.match(said, /config \[-g\|--global\]/u);
  });

  it('hides every kind of GitHub token', () => {
    const said = composerSaid(
      [
        'ghp_PLANTED0123456789',
        'gho_PLANTED0123456789',
        'ghu_PLANTED0123456789',
        'ghr_PLANTED0123456789',
        'github_pat_PLANTED_0123456789',
      ].join(' '),
    );

    assert.doesNotMatch(said, /PLANTED/u);
  });

  it('hides what the extension’s own filter hides, a password in an address', () => {
    const said = composerSaid('Downloading https://deploy:hunter2@repo.example.test/packages.json');

    assert.doesNotMatch(said, /hunter2/u);
    assert.match(said, /repo\.example\.test/u);
  });

  it('keeps the rest of what Composer said', () => {
    assert.equal(
      composerSaid('Nothing to install, update or remove'),
      'Nothing to install, update or remove',
    );
  });

  it('tests a pattern against the raw output, and fails with only the filtered output in the message', () => {
    const output =
      'Your configuration does not allow connections to http://deploy:hunter2@repo.example.test/';

    assert.doesNotThrow(() => assertComposerSaid(output, /connections to http:\/\//u));
    assert.throws(
      () => assertComposerDidNotSay(output, /connections to http:\/\//u),
      (error: Error) =>
        !error.message.includes('hunter2') && error.message.includes('repo.example.test'),
    );
    assert.throws(
      () => assertComposerSaid(output, /nothing like this/u),
      (error: Error) => !error.message.includes('hunter2'),
    );
  });
});
