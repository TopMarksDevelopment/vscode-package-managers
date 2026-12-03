import assert from 'node:assert/strict';

import { assertNoLeak, leakPattern } from './support/secrets';
import { assertFast } from './support/timing';
import { filterToolOutput } from '../extension/toolOutput';

const SECRET = 'PLANTED-tok-S3CR3T-9f2b-xyzzy';
const LEAK = leakPattern(SECRET, `deploy:${SECRET}`);

describe('filterToolOutput', () => {
  it('reduces each address a tool printed to its host, whatever it holds after the host', () => {
    const lines = [
      `npm http fetch GET 401 https://deploy:${SECRET}@registry.example.test/${SECRET}/left-pad?token=${SECRET} 12ms`,
      `Downloading https://repo.example.test/dist/${SECRET}.zip`,
      `git clone ssh://git:${SECRET}@git.example.test/org/repo.git`,
    ].join('\n');
    const filtered = filterToolOutput(lines);

    assertNoLeak(LEAK, { filtered });
    assert.match(filtered, /npm http fetch GET 401 registry\.example\.test 12ms/u);
    assert.match(filtered, /Downloading repo\.example\.test/u);
  });

  it('hides the value of a token, a password or a header, written the way a tool writes them', () => {
    const lines = [
      `//registry.example.test/:_authToken=${SECRET}`,
      `_auth = "${SECRET}"`,
      `//pw.example.test/:_password='${SECRET}'`,
      `npm warn config password: ${SECRET}`,
      `Authorization: Bearer ${SECRET}`,
      `authorization=Basic ${Buffer.from(`deploy:${SECRET}`).toString('base64')}`,
      `{"access_token":"${SECRET}","api_key": "${SECRET}"}`,
      `Using Bearer ${SECRET} for the request`,
    ].join('\n');
    const filtered = filterToolOutput(lines);

    assertNoLeak(LEAK, { filtered });
    assert.match(filtered, /_authToken=\*\*\*/u);
    assert.match(filtered, /Authorization: \*\*\*/u);
  });

  it('leaves the rest of what a tool said as it was', () => {
    const output = [
      'added 1 package, and audited 2 packages in 1s',
      'npm warn deprecated left-pad@1.3.0: use String.prototype.padStart()',
      'Problem 1',
      '  - Root composer.json requires acme/one ^9.0.0 -> found acme/one[1.0.0, 2.0.0]',
      'The token budget is low, and the password policy is on page 3.',
      'Basic usage: composer require <package>',
      '',
    ].join('\n');

    assert.equal(filterToolOutput(output), output);
  });

  it('takes time that grows with the output, whatever the output is made of', () => {
    for (const piece of [
      'token',
      'token ',
      ' =',
      'Bearer ',
      'a.',
      'password: ',
      '"',
      ' '.repeat(50),
    ]) {
      assertFast(`repeats of ${JSON.stringify(piece)}`, () =>
        filterToolOutput(piece.repeat(Math.ceil(300_000 / piece.length))),
      );
    }
  });
});
