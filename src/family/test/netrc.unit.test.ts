import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { assertFast } from './support/timing';
import { MAX_NETRC_CHARACTERS, netrcFile, parseNetrc } from '../extension/netrc';

const basic = (login: string, password: string): string =>
  `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}`;

describe('parseNetrc', () => {
  it('finds the login and password of a machine, matching the host and port as written', () => {
    const netrc = parseNetrc(
      [
        'machine proxy.example login alice password s3cret',
        'machine 127.0.0.1:18482 login bob password hunter2',
      ].join('\n'),
    );

    assert.equal(netrc.authorization('proxy.example'), basic('alice', 's3cret'));
    assert.equal(netrc.authorization('127.0.0.1:18482'), basic('bob', 'hunter2'));
    // Seen with Go 1.24.7: an entry without the port matched nothing for a URL that had one.
    assert.equal(netrc.authorization('proxy.example:8443'), undefined);
    assert.equal(netrc.authorization('127.0.0.1'), undefined);
    assert.equal(netrc.authorization('other.example'), undefined);
  });

  it('reads the forms a .netrc is written in: one line, several lines, comments, extra tokens', () => {
    const netrc = parseNetrc(
      [
        '# a comment line',
        'machine a.example',
        '  login one',
        '  password two',
        'machine b.example login three password four account five',
        'machine c.example password nine login eight',
      ].join('\n'),
    );

    assert.equal(netrc.authorization('a.example'), basic('one', 'two'));
    assert.equal(netrc.authorization('b.example'), basic('three', 'four'));
    assert.equal(netrc.authorization('c.example'), basic('eight', 'nine'));
  });

  it('uses the first entry for a machine, and none that lacks a login or a password', () => {
    const netrc = parseNetrc(
      [
        'machine a.example login first password one',
        'machine a.example login second password two',
        'machine b.example login only',
        'machine c.example password only',
      ].join('\n'),
    );

    assert.equal(netrc.authorization('a.example'), basic('first', 'one'));
    assert.equal(netrc.authorization('b.example'), undefined);
    assert.equal(netrc.authorization('c.example'), undefined);
  });

  it('skips a macro, and ignores the default entry, which this view does not use', () => {
    const netrc = parseNetrc(
      [
        'macdef init',
        'machine hidden.example login in password macro',
        '',
        'machine a.example login one password two',
        'default login anyone password anything',
      ].join('\n'),
    );

    assert.equal(netrc.authorization('hidden.example'), undefined);
    assert.equal(netrc.authorization('a.example'), basic('one', 'two'));
    assert.equal(netrc.authorization('anything.example'), undefined);
  });

  // Each of these read a credential Go would read too, but `curl`, Python's `netrc` and pip would
  // not; the view takes the narrower reading, which can only send less.
  it('stops at `default` wherever it stands, so its password never completes another entry', () => {
    const netrc = parseNetrc(
      [
        'machine a.example login one password two',
        'machine b.example login nopassword default x password PLANTED-hunter2',
        'machine c.example login three password four',
      ].join('\n'),
    );

    assert.equal(netrc.authorization('a.example'), basic('one', 'two'));
    assert.equal(netrc.authorization('b.example'), undefined);
    assert.equal(netrc.authorization('c.example'), undefined);
  });

  it('reads an entry that is commented out as a comment', () => {
    const netrc = parseNetrc(
      [
        '#machine old.example login retired password PLANTED-hunter2',
        '  # was: machine older.example login retired password PLANTED-hunter2',
        'machine a.example login one password #two',
      ].join('\n'),
    );

    assert.equal(netrc.authorization('old.example'), undefined);
    assert.equal(netrc.authorization('older.example'), undefined);
    assert.equal(netrc.authorization('a.example'), basic('one', '#two'));
  });

  it('uses no login or password that could not be one header value', () => {
    const netrc = parseNetrc(
      [
        'machine a.example login al:ice password ok',
        `machine b.example login ok password ${'x'.repeat(4097)}`,
        'machine c.example login ok password a\u0001b',
        `machine d.example login ${'y'.repeat(4096)} password fine`,
      ].join('\n'),
    );

    assert.equal(netrc.authorization('a.example'), undefined, 'a colon in the user name');
    assert.equal(netrc.authorization('b.example'), undefined, 'over 4,096 characters');
    assert.equal(netrc.authorization('c.example'), undefined, 'a control character');
    assert.equal(netrc.authorization('d.example'), basic('y'.repeat(4096), 'fine'));
  });

  it('holds what it read in private fields and prints as nothing', () => {
    const netrc = parseNetrc('machine a.example login alice password PLANTED-netrc-pw');
    const shown = [
      JSON.stringify(netrc),
      String(netrc),
      inspect(netrc, { depth: 6, showHidden: true }),
      JSON.stringify(Object.getOwnPropertyNames(netrc)),
    ].join('\n');

    assert.doesNotMatch(shown, /alice|PLANTED-netrc-pw|YWxpY2U/u);
  });

  it('reads a hostile file quickly: a huge file, endless entries, a name such as __proto__', () => {
    assertFast(
      'a hostile .netrc',
      () => {
        const many = Array.from(
          { length: 50_000 },
          (_, index) => `machine h${String(index)} login a password b`,
        ).join('\n');
        const netrc = parseNetrc(
          `machine __proto__ login a password b\n${many}`.slice(0, MAX_NETRC_CHARACTERS),
        );

        assert.equal(netrc.authorization('__proto__'), basic('a', 'b'));
        assert.equal(netrc.authorization('constructor'), undefined);
        assert.equal(({} as Record<string, unknown>).a, undefined);
      },
      3000,
    );
    assertFast('one enormous line', () => parseNetrc('machine '.repeat(300_000)), 3000);
  });
});

describe('netrcFile', () => {
  it('is the file NETRC names, else .netrc in the home folder (_netrc on Windows)', () => {
    assert.equal(netrcFile({ NETRC: '/home/me/custom' }, 'linux', '/home/me'), '/home/me/custom');
    assert.equal(netrcFile({}, 'linux', '/home/me'), '/home/me/.netrc');
    assert.equal(netrcFile({}, 'win32', 'C:\\Users\\me'), 'C:\\Users\\me\\_netrc');
  });

  it('is none for a relative path, which would be resolved in whichever folder the host runs in', () => {
    assert.equal(netrcFile({ NETRC: 'netrc' }, 'linux', '/home/me'), undefined);
    assert.equal(netrcFile({ NETRC: './.netrc' }, 'linux', '/home/me'), undefined);
    assert.equal(netrcFile({}, 'linux', ''), undefined);
  });
});
