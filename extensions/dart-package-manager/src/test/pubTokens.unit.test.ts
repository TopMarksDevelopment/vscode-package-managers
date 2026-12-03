import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { assertNoLeak, leakPattern } from '../../../../src/family/test/support/secrets';
import { MAX_TOKENS_FILE_CHARACTERS, parsePubTokens, tokensFileOf } from '../extension/pubTokens';

/** Every fake token carries a word the CI secret scan knows is planted. */
const TOKEN = 'PLANTED-S3CR3T-token-1';
const OTHER = 'PLANTED-S3CR3T-token-2';
const ENV_TOKEN = 'PLANTED-S3CR3T-from-env';

const file = (hosted: readonly unknown[], version: unknown = 1): string =>
  JSON.stringify({ hosted, version });

describe('where pub-tokens.json is, as cli_util’s applicationConfigHome says', () => {
  it('is under XDG_CONFIG_HOME on Linux, else ~/.config', () => {
    assert.deepEqual(tokensFileOf('linux', { HOME: '/home/me', XDG_CONFIG_HOME: '/cfg' }), {
      kind: 'path',
      path: '/cfg/dart/pub-tokens.json',
    });
    assert.deepEqual(tokensFileOf('linux', { HOME: '/home/me' }), {
      kind: 'path',
      path: '/home/me/.config/dart/pub-tokens.json',
    });
  });

  it('is under Application Support on macOS and %APPDATA% on Windows', () => {
    assert.deepEqual(tokensFileOf('darwin', { HOME: '/Users/me' }), {
      kind: 'path',
      path: '/Users/me/Library/Application Support/dart/pub-tokens.json',
    });
    assert.deepEqual(tokensFileOf('win32', { APPDATA: String.raw`C:\Users\me\AppData\Roaming` }), {
      kind: 'path',
      path: String.raw`C:\Users\me\AppData\Roaming\dart\pub-tokens.json`,
    });
  });

  it('is nowhere when the folder would be relative, which pub would read from the project', () => {
    for (const [platform, env] of [
      ['linux', { HOME: '/home/me', XDG_CONFIG_HOME: 'cfg' }],
      ['linux', { HOME: '/home/me', XDG_CONFIG_HOME: '' }],
      ['linux', {}],
      ['darwin', { HOME: 'me' }],
      ['win32', { APPDATA: String.raw`AppData` }],
      ['win32', {}],
    ] as const) {
      const place = tokensFileOf(platform, env);

      assert.equal(place.kind, 'none', `${platform} ${JSON.stringify(env)}`);
    }
  });
});

describe('pub-tokens.json, read by pub’s own rules', () => {
  it('gives a token for an entry, by the normalised address', () => {
    const credentials = parsePubTokens(
      file([{ token: TOKEN, url: 'https://Corp.Example/pub' }]),
      {},
    );
    const token = credentials.tokenFor('https://corp.example/pub/');

    assert.ok(token);
    assert.equal(token.from, 'file');
    assert.equal(
      token.authorizationFor('https://corp.example/pub/api/packages/x'),
      `Bearer ${TOKEN}`,
    );
    assert.equal(credentials.facts.entries, 1);
  });

  it('reads pub.dartlang.org as pub.dev', () => {
    const credentials = parsePubTokens(
      file([{ token: TOKEN, url: 'https://pub.dartlang.org' }]),
      {},
    );

    assert.ok(credentials.tokenFor('https://pub.dev'));
  });

  it('takes an env entry’s token from the variable it names, when it is sent', () => {
    const credentials = parsePubTokens(file([{ env: 'CORP_TOKEN', url: 'https://corp.example' }]), {
      CORP_TOKEN: ENV_TOKEN,
    });
    const token = credentials.tokenFor('https://corp.example');

    assert.equal(token?.from, 'env');
    assert.equal(token.envName, 'CORP_TOKEN');
    assert.equal(
      token.authorizationFor('https://corp.example/api/packages/x'),
      `Bearer ${ENV_TOKEN}`,
    );
  });

  it('gives no token at all from a file whose version is not 1', () => {
    for (const version of [2, '1', 0, null, 'absent']) {
      const hosted = [{ token: TOKEN, url: 'https://corp.example' }];
      const credentials = parsePubTokens(
        version === 'absent' ? JSON.stringify({ hosted }) : file(hosted, version),
        {},
      );

      assert.equal(credentials.tokenFor('https://corp.example'), undefined, String(version));
      assert.ok(credentials.facts.problems.length > 0);
    }
  });

  it('gives none from text that is not JSON, not an object, or has no list', () => {
    for (const text of ['{', '[]', 'null', '{"version":1}', '{"version":1,"hosted":{}}']) {
      const credentials = parsePubTokens(text, {});

      assert.equal(credentials.tokenFor('https://corp.example'), undefined, text);
    }
  });

  it('refuses a file over its size bound without reading it', () => {
    const credentials = parsePubTokens(
      `${file([{ token: TOKEN, url: 'https://corp.example' }])}${' '.repeat(MAX_TOKENS_FILE_CHARACTERS)}`,
      {},
    );

    assert.equal(credentials.tokenFor('https://corp.example'), undefined);
    assert.match(credentials.facts.problems.join(' '), /larger/u);
  });

  it('skips an entry with both token and env, or neither, or an address pub refuses', () => {
    const credentials = parsePubTokens(
      file([
        { env: 'CORP_TOKEN', token: TOKEN, url: 'https://a.example' },
        { url: 'https://b.example' },
        { token: TOKEN, url: 'https://user:hunter2@c.example' },
        { token: TOKEN, url: 'c.example' },
        { token: TOKEN, url: 'https://c.example/?q' },
        { token: TOKEN, url: 42 },
        'https://d.example',
        { token: 7, url: 'https://e.example' },
        { env: 'not a name', url: 'https://f.example' },
      ]),
      { CORP_TOKEN: ENV_TOKEN },
    );

    for (const host of ['a', 'b', 'c', 'd', 'e', 'f']) {
      assert.equal(credentials.tokenFor(`https://${host}.example`), undefined, host);
    }

    assert.equal(credentials.facts.entries, 0);
    assert.equal(credentials.facts.skipped, 9);
    assertNoLeak(leakPattern(TOKEN, ENV_TOKEN, 'hunter2'), { facts: credentials.facts });
  });

  it('uses the first entry for an address, as pub does, even when its token cannot be sent', () => {
    const credentials = parsePubTokens(
      file([
        { env: 'UNSET_TOKEN', url: 'https://corp.example' },
        { token: OTHER, url: 'https://corp.example/' },
      ]),
      {},
    );
    const token = credentials.tokenFor('https://corp.example');

    assert.equal(token?.envName, 'UNSET_TOKEN');
    assert.ok(token.unusable);
    assert.equal(token.authorizationFor('https://corp.example/api/packages/x'), undefined);
  });

  it('never uses a value that is not pub’s token pattern, or too long', () => {
    for (const value of [
      `${TOKEN}\r\nX-Evil: 1`,
      `${TOKEN} more`,
      '',
      `${TOKEN}é`,
      `PLANTED${'a'.repeat(5000)}`,
    ]) {
      const credentials = parsePubTokens(file([{ env: 'T', url: 'https://corp.example' }]), {
        T: value,
      });
      const token = credentials.tokenFor('https://corp.example');

      assert.ok(token?.unusable, JSON.stringify(value.slice(0, 30)));
      assert.equal(token.authorizationFor('https://corp.example/api/packages/x'), undefined);
    }
  });

  it('never sends a token over plain http to another machine, and does to this one', () => {
    const credentials = parsePubTokens(
      file([
        { token: TOKEN, url: 'http://corp.example' },
        { token: OTHER, url: 'http://localhost:8080' },
        { token: OTHER, url: 'http://127.0.0.1:8080' },
        { token: OTHER, url: 'http://[::1]:8080' },
      ]),
      {},
    );

    assert.ok(credentials.tokenFor('http://corp.example')?.unusable);
    assert.equal(
      credentials.tokenFor('http://corp.example')?.authorizationFor('http://corp.example/api/x'),
      undefined,
    );

    for (const base of ['http://localhost:8080', 'http://127.0.0.1:8080', 'http://[::1]:8080']) {
      assert.equal(
        credentials.tokenFor(base)?.authorizationFor(`${base}/api/packages/x`),
        `Bearer ${OTHER}`,
        base,
      );
    }
  });
});

describe('the token rule: the hosted URL equals the entry’s, then pub’s prefix test on what is sent', () => {
  const credentials = parsePubTokens(
    file([{ token: TOKEN, url: 'https://host.example/pub/' }]),
    {},
  );

  it('picks no token for a hosted URL that is not the entry’s exactly', () => {
    for (const hosted of [
      'https://host.example/pub/x/',
      'https://host.example/PUB/',
      'https://host.example/pub-evil/',
      'https://host.example:8443/pub/',
      'https://host.example',
      'http://host.example/pub/',
      'https://host.example.evil.example/pub/',
      'https://evil.example/pub/',
    ]) {
      assert.equal(credentials.tokenFor(hosted), undefined, hosted);
    }
  });

  it('sends it only on a request whose serialised URL is under the entry’s', () => {
    const token = credentials.tokenFor('https://host.example/pub/');

    assert.ok(token);
    assert.equal(
      token.authorizationFor('https://host.example/pub/api/packages/x'),
      `Bearer ${TOKEN}`,
    );
    assert.equal(
      token.authorizationFor('https://HOST.example/pub/api/packages/x'),
      undefined,
      'the text sent must be the serialised URL',
    );

    for (const request of [
      'https://host.example/pub-evil/api/packages/x',
      'https://host.example/api/packages/x',
      'https://host.example@evil.example/pub/api/packages/x',
      'https://host.example./pub/api/packages/x',
      'https://host.example/pub/%2e%2e/api/packages/x',
      String.raw`https://host.example/pub\..\api/packages/x`,
      'https://host.example/pub/../other/api/packages/x',
      'https://host.example:444/pub/api/packages/x',
      'https://evil.example/pub/api/packages/x',
      'http://host.example/pub/api/packages/x',
      'not a url',
    ]) {
      assert.equal(token.authorizationFor(request), undefined, request);
    }
  });

  it('holds tokens where no state, JSON or printed object can show them', () => {
    const token = credentials.tokenFor('https://host.example/pub/');
    const pattern = leakPattern(TOKEN);

    assertNoLeak(pattern, {
      credentials: JSON.stringify(credentials),
      facts: credentials.facts,
      printedCredentials: inspect(credentials, { depth: 10, showHidden: true }),
      printedToken: inspect(token, { depth: 10, showHidden: true }),
      string: String(token),
      token: JSON.stringify(token),
    });
  });

  it('removes every token value from text it is given, such as pub’s output', () => {
    const env = { CORP_TOKEN: ENV_TOKEN };
    const both = parsePubTokens(
      file([
        { token: TOKEN, url: 'https://a.example' },
        { env: 'CORP_TOKEN', url: 'https://b.example' },
      ]),
      env,
    );
    const text = `401 from a.example: message="${TOKEN}" and ${ENV_TOKEN}.`;

    assertNoLeak(leakPattern(TOKEN, ENV_TOKEN), { redacted: both.redact(text) });
  });

  it('removes every token the file holds, even one this view never sends but pub may', () => {
    const plain = 'PLANTED-S3CR3T-plain-http';
    const later = 'PLANTED-S3CR3T-second-entry';
    const odd = 'PLANTED S3CR3T with a space';
    const skipped = 'PLANTED-S3CR3T-skipped';
    const unusableEnv = 'PLANTED S3CR3T env with a space';
    const credentials = parsePubTokens(
      file([
        // pub sends this over plain http; the view refuses to.
        { token: plain, url: 'http://a.example' },
        { token: TOKEN, url: 'https://b.example' },
        // A second entry for the same address: pub reads only the first.
        { token: later, url: 'https://b.example/' },
        { token: odd, url: 'https://c.example' },
        { env: 'ODD_TOKEN', url: 'https://d.example' },
        // An entry pub skips: both a token and a variable.
        { env: 'CORP_TOKEN', token: skipped, url: 'https://e.example' },
      ]),
      { CORP_TOKEN: ENV_TOKEN, ODD_TOKEN: unusableEnv },
    );
    const text = [plain, TOKEN, later, odd, skipped, unusableEnv, ENV_TOKEN].join(' | ');

    assert.equal(
      credentials.tokenFor('http://a.example')?.authorizationFor('http://a.example/x'),
      undefined,
    );
    assertNoLeak(leakPattern(plain, TOKEN, later, odd, skipped, unusableEnv, ENV_TOKEN), {
      redacted: credentials.redact(text),
      encoded: credentials.redact(encodeURIComponent(plain)),
    });
  });

  it('removes the longest token first, so a shorter one inside it leaves none of it showing', () => {
    const short = 'PLANTED';
    const long = 'PLANTED-hunter2-LONGER';
    // The shorter first, as the file's order would have it removed first.
    const credentials = parsePubTokens(
      file([
        { token: short, url: 'https://a.example' },
        { token: long, url: 'https://b.example' },
      ]),
      {},
    );
    const redacted = credentials.redact(`pub said ${long} and ${short}.`);

    assert.equal(redacted, 'pub said [token] and [token].');
  });

  it('hides pub’s output whole when the file is too large to read in full', () => {
    const credentials = parsePubTokens(
      file([
        { token: TOKEN, url: 'https://a.example' },
        { pad: 'x'.repeat(MAX_TOKENS_FILE_CHARACTERS), url: 'https://b.example' },
      ]),
      {},
    );
    const output = credentials.redactPubOutput(`Authentication error: message="${TOKEN}"`);

    assert.equal(credentials.facts.state, 'unread');
    assertNoLeak(leakPattern(TOKEN), { output });
    assert.match(output, /pub-tokens\.json/u);
    assert.equal(credentials.redactPubOutput(''), '');
  });

  it('shows pub’s output, its tokens taken out, when the file was read in full or is not there', () => {
    const credentials = parsePubTokens(file([{ token: TOKEN, url: 'https://a.example' }]), {});
    const missing = parsePubTokens(undefined, {});

    assert.equal(credentials.redactPubOutput(`got ${TOKEN}`), 'got [token]');
    assert.equal(missing.redactPubOutput('Resolving dependencies...'), 'Resolving dependencies...');
  });

  it('reads a variable an entry names only from the environment itself', () => {
    const credentials = parsePubTokens(file([{ env: '__proto__', url: 'https://a.example' }]), {});

    assert.equal(credentials.tokenFor('https://a.example')?.unusable?.includes('not set'), true);
  });

  it('tells two readings apart only by what they would send', () => {
    const one = parsePubTokens(file([{ token: TOKEN, url: 'https://a.example' }]), {});

    assert.ok(one.sameAs(parsePubTokens(file([{ token: TOKEN, url: 'https://a.example/' }]), {})));
    assert.ok(!one.sameAs(parsePubTokens(file([{ token: OTHER, url: 'https://a.example' }]), {})));
    assert.ok(!one.sameAs(parsePubTokens(undefined, {})));
  });
});
