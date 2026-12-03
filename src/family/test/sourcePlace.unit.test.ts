import assert from 'node:assert/strict';

import { assertFast } from './support/timing';
import {
  hostOfAddress,
  maskAddresses,
  placeOfSource,
  toErrorMessage,
} from '../extension/sourcePlace';

describe('placeOfSource', () => {
  it('says the host of an address, with its port, and nothing that follows or precedes it', () => {
    assert.equal(
      placeOfSource('https://Pkgs.Dev.Azure.test:8443/org/_packaging/feed/nuget/v3/index.json'),
      'pkgs.dev.azure.test:8443',
    );
    assert.equal(placeOfSource('https://user:pw@feed.acme.test/v3/index.json'), 'feed.acme.test');
    assert.equal(
      placeOfSource('https://feed.acme.test/v3/index.json?token=abc#x'),
      'feed.acme.test',
    );
    assert.equal(placeOfSource('https://feed.acme.test/t0k3n/npm/'), 'feed.acme.test');
    assert.equal(placeOfSource('http://localhost:4873/'), 'localhost:4873');
  });

  it('says a local folder as it is written, in every form a package manager takes one', () => {
    for (const folder of [
      'C:\\feeds\\local',
      'c:/feeds',
      '\\\\server\\share\\feed',
      '/srv/feed',
      './feed',
      '../feed',
      '~/feed',
      'feeds/local',
      'file:///C:/feeds',
    ]) {
      assert.equal(placeOfSource(folder), folder, folder);
    }
  });

  it('describes nothing it cannot tell from a credential', () => {
    for (const value of [
      '',
      '   ',
      'user:pw@feed.acme.test/v3',
      'https//user:pw@feed.acme.test',
      'feed.acme.test?token=abc',
      'x'.repeat(201),
      '/'.concat('x'.repeat(200)),
    ]) {
      assert.equal(placeOfSource(value), undefined, value);
    }
  });

  it('never repeats user info, a path or a query of an address', () => {
    for (const address of [
      'https://deploy:s3cret@feed.acme.test/api/s3cret/index.json?apikey=s3cret',
      'https://s3cret@feed.acme.test/',
      'https://feed.acme.test/s3cret/',
      'https://feed.acme.test/?k=s3cret',
    ]) {
      assert.doesNotMatch(placeOfSource(address) ?? '', /s3cret|deploy|apikey/u, address);
    }
  });
});

describe('hostOfAddress', () => {
  it('reads the scp-like form of a git address only when asked to', () => {
    assert.equal(hostOfAddress('git@github.com:acme/x.git', { scp: true }), 'github.com');
    assert.equal(
      hostOfAddress('deploy:pw@git.acme.test:acme/x.git', { scp: true }),
      'git.acme.test',
    );
    assert.equal(hostOfAddress('git@github.com:acme/x.git'), undefined);
  });
});

describe('maskAddresses', () => {
  it('reduces each address in free text to its host, and leaves the rest as it was', () => {
    assert.equal(
      maskAddresses(
        'Unable to load https://deploy:s3cret@pkgs.example.test/org/s3cret/index.json?apikey=s3cret (HTTP 401) and "http://localhost:4873/x".',
      ),
      'Unable to load pkgs.example.test (HTTP 401) and "localhost:4873".',
    );
    assert.equal(
      maskAddresses('Nothing to mask: C:\feeds and file:///C:/feeds'),
      'Nothing to mask: C:\feeds and file:///C:/feeds',
    );
    assert.equal(maskAddresses(''), '');
  });

  it('never repeats user info, a path or a query, whatever surrounds the address', () => {
    for (const text of [
      'GET https://u:s3cret@feed.test/a/s3cret?k=s3cret failed',
      'see <https://feed.test/s3cret>, or `https://feed.test/s3cret/`',
      'two: https://a.test/s3cret https://b.test/?s3cret',
      'ssh://git:s3cret@git.test/x.git',
    ]) {
      assert.doesNotMatch(maskAddresses(text), /s3cret/u, text);
    }
  });

  it('takes time that grows with the text, whatever the text is made of', () => {
    // Free text from a tool echoes names a repository chose, so any shape of it may arrive.
    for (const piece of ['a.', 'a+', 'a-', 'a0.', 'ab.cd-']) {
      assertFast(`repeats of ${piece}`, () => maskAddresses(piece.repeat(40_000)));
    }
  });

  it('still reads a scheme that is long, up to the length real ones are', () => {
    assert.equal(maskAddresses('x git+ssh://u:s3cret@h.test/p y'), 'x h.test y');
    assert.equal(maskAddresses('x a.b-c+d://h.test/s3cret y'), 'x h.test y');
  });

  it('is one pass over the text, however long', () => {
    const started = Date.now();
    maskAddresses('x://'.repeat(100_000));

    assert.ok(Date.now() - started < 5000);
  });
});

describe('toErrorMessage', () => {
  it('says an error’s message with each address in it reduced to its host', () => {
    const error = new Error(
      'GET https://deploy:s3cret@feed.test/a/s3cret?k=s3cret failed with 401',
    );

    assert.equal(toErrorMessage(error), 'GET feed.test failed with 401');
  });

  it('says anything else that was thrown the same way, or the words it is given for it', () => {
    assert.equal(toErrorMessage('refused by https://u:s3cret@host.test/x'), 'refused by host.test');
    assert.equal(
      toErrorMessage({ message: 'https://u:s3cret@host.test/x' }, 'Unknown error.'),
      'Unknown error.',
    );
    assert.doesNotMatch(
      toErrorMessage({ toString: () => 'ssh://git:s3cret@git.test/x.git' }),
      /s3cret/u,
    );
    assert.equal(toErrorMessage(undefined, 'Unknown error.'), 'Unknown error.');
  });
});
