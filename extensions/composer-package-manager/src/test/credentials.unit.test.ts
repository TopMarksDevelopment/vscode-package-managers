import assert from 'node:assert/strict';
import { inspect } from 'node:util';

import { Credentials, NO_AUTH, parseAuth } from '../extension/credentials';

const SECRET = 'tok-S3CR3T-9f2b';
const basic = (host: string, username = 'deploy', password = SECRET): unknown => ({
  'http-basic': { [host]: { password, username } },
});

const header = (credentials: Credentials, url: string): string | undefined =>
  credentials.authorization(url);

describe('parseAuth', () => {
  it('reads http-basic and bearer, and nothing that belongs to VCS access', () => {
    const auth = parseAuth({
      'bitbucket-oauth': { 'bitbucket.org': { 'consumer-key': 'k', 'consumer-secret': 's' } },
      bearer: { 'b.example.test': 'abc123' },
      'github-oauth': { 'github.com': 'ghp_x' },
      'gitlab-token': { 'gitlab.com': 'glpat-x' },
      'http-basic': { 'a.example.test': { password: 'pw', username: 'me' } },
    });

    assert.deepEqual(auth.hosts(), { basic: ['a.example.test'], bearer: ['b.example.test'] });
  });

  it('skips an entry that is not usable rather than guessing', () => {
    const auth = parseAuth({
      bearer: { 'a.test': 'has space', 'b.test': 'line\nbreak', 'c.test': '', 'd.test': 7 },
      'http-basic': {
        'e.test': { username: 'only-a-user' },
        'f.test': { password: 'p', username: '' },
        'g.test': 'text',
      },
    });

    assert.deepEqual(auth.hosts(), { basic: [], bearer: [] });
    assert.deepEqual(parseAuth(null).hosts(), NO_AUTH.hosts());
    assert.deepEqual(parseAuth([]).hosts(), NO_AUTH.hosts());
  });
});

describe('Credentials', () => {
  it('sends basic as an Authorization header to the exact host it names', () => {
    const credentials = Credentials.from(parseAuth(basic('repo.example.test', 'me', 'pw')));

    assert.equal(
      header(credentials, 'https://repo.example.test/packages.json'),
      `Basic ${Buffer.from('me:pw').toString('base64')}`,
    );
  });

  it('sends bearer as a Bearer header', () => {
    const credentials = Credentials.from(parseAuth({ bearer: { 'repo.example.test': 'abc123' } }));

    assert.equal(header(credentials, 'https://repo.example.test/x'), 'Bearer abc123');
  });

  it('sends nothing to a host it does not name, however alike', () => {
    const credentials = Credentials.from(parseAuth(basic('repo.example.test')));

    for (const url of [
      'https://example.test/',
      'https://evil.repo.example.test/',
      'https://repo.example.test.evil.test/',
      'https://repo.example.test:8443/',
      'https://repo.example.testing/',
      'https://notrepo.example.test/',
      'https://evil.test/repo.example.test',
      'https://evil.test/?repo.example.test',
    ]) {
      assert.equal(header(credentials, url), undefined, url);
    }
  });

  it('names a port as Composer does, so a port is part of the host', () => {
    const credentials = Credentials.from(parseAuth(basic('127.0.0.1:8080')));

    assert.notEqual(header(credentials, 'http://127.0.0.1:8080/packages.json'), undefined);
    assert.equal(header(credentials, 'http://127.0.0.1:8081/packages.json'), undefined);
    assert.equal(header(credentials, 'http://127.0.0.1/packages.json'), undefined);
  });

  it('matches the host whatever its case', () => {
    const credentials = Credentials.from(parseAuth(basic('Repo.Example.Test')));

    assert.notEqual(header(credentials, 'https://REPO.example.test/'), undefined);
  });

  it('sends nothing over plain HTTP to another machine, and does over HTTP to this one', () => {
    const credentials = Credentials.from(
      parseAuth({
        'http-basic': {
          '127.0.0.1': { password: 'p', username: 'u' },
          'localhost:3000': { password: 'p', username: 'u' },
          'repo.example.test': { password: 'p', username: 'u' },
        },
      }),
    );

    assert.equal(header(credentials, 'http://repo.example.test/'), undefined);
    assert.notEqual(header(credentials, 'http://127.0.0.1/'), undefined);
    assert.notEqual(header(credentials, 'http://localhost:3000/'), undefined);
    assert.notEqual(header(credentials, 'https://repo.example.test/'), undefined);
  });

  it('sends nothing to an address that is not one, or that holds a user name of its own', () => {
    const credentials = Credentials.from(parseAuth(basic('repo.example.test')));

    for (const url of [
      'not a url',
      '',
      'ftp://repo.example.test/',
      'https://u:p@repo.example.test/',
    ]) {
      assert.equal(header(credentials, url), undefined, url);
    }
  });

  it('lets a later layer win for a host, as Composer merges global, project and COMPOSER_AUTH', () => {
    const global = parseAuth(basic('repo.example.test', 'g', 'global-pw'));
    const project = parseAuth(basic('repo.example.test', 'p', 'project-pw'));
    const environment = parseAuth(basic('repo.example.test', 'e', 'env-pw'));
    const expected = (user: string, password: string): string =>
      `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`;
    const url = 'https://repo.example.test/';

    assert.equal(header(Credentials.from(global), url), expected('g', 'global-pw'));
    assert.equal(header(Credentials.from(global, project), url), expected('p', 'project-pw'));
    assert.equal(
      header(Credentials.from(global, project, environment), url),
      expected('e', 'env-pw'),
    );
  });

  it('keeps entries for other hosts from different layers', () => {
    const credentials = Credentials.from(
      parseAuth(basic('a.example.test')),
      parseAuth(basic('b.example.test')),
    );

    assert.equal(credentials.has('https://a.example.test/'), true);
    assert.equal(credentials.has('https://b.example.test/'), true);
    assert.equal(credentials.has('https://c.example.test/'), false);
  });

  it('prefers a bearer token to basic for the same host, as Composer does', () => {
    const credentials = Credentials.from(
      parseAuth({
        bearer: { 'repo.example.test': 'tok' },
        'http-basic': { 'repo.example.test': { password: 'p', username: 'u' } },
      }),
    );

    assert.equal(header(credentials, 'https://repo.example.test/'), 'Bearer tok');
  });

  it('says only that a credential exists, and tells two apart without showing either', () => {
    const one = Credentials.from(parseAuth(basic('repo.example.test', 'u', 'one')));
    const two = Credentials.from(parseAuth(basic('repo.example.test', 'u', 'two')));
    const url = 'https://repo.example.test/';

    assert.equal(one.has(url), true);
    assert.equal(Credentials.none.has(url), false);
    assert.notEqual(one.fingerprint(url), two.fingerprint(url));
    assert.equal(one.fingerprint(url), one.fingerprint(url));
    assert.equal(Credentials.none.fingerprint(url), '');
    assert.doesNotMatch(one.fingerprint(url), /one|u:/u);
  });

  it('gives away nothing when printed, serialised, spread or inspected', () => {
    const credentials = Credentials.from(parseAuth(basic('repo.example.test')));
    const shown = [
      String(credentials),
      `${credentials as unknown as string}`,
      JSON.stringify(credentials),
      JSON.stringify({ credentials }),
      inspect(credentials, { depth: 10, showHidden: true }),
      inspect({ nested: { credentials } }, { depth: 10, showHidden: true }),
      JSON.stringify({ ...credentials }),
      JSON.stringify(Object.getOwnPropertyNames(credentials)),
      JSON.stringify(Object.entries(credentials)),
    ].join('\n');

    assert.doesNotMatch(shown, new RegExp(SECRET, 'u'));
    assert.doesNotMatch(shown, new RegExp(Buffer.from(`deploy:${SECRET}`).toString('base64'), 'u'));
  });
});
