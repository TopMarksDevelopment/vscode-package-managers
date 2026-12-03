import assert from 'node:assert/strict';

import { normalizeHostedUrl, PUB_DEV } from '../extension/hostedUrl';

function accepted(text: string): string {
  const result = normalizeHostedUrl(text);
  assert.equal(result.kind, 'url', `${text}: ${result.kind === 'refused' ? result.reason : ''}`);
  return result.kind === 'url' ? result.url : '';
}

function refused(text: string): string {
  const result = normalizeHostedUrl(text);
  assert.equal(result.kind, 'refused', text);
  return result.kind === 'refused' ? result.reason : '';
}

describe('hosted URLs, normalised as pub’s validateAndNormalizeHostedUrl does', () => {
  it('keeps the scheme, host and port, and drops a path of only /', () => {
    assert.equal(accepted('https://pub.dev'), PUB_DEV);
    assert.equal(accepted('https://pub.dev/'), PUB_DEV);
    assert.equal(accepted('http://localhost:8080'), 'http://localhost:8080');
    assert.equal(accepted('HTTPS://Corp.Example'), 'https://corp.example');
  });

  it('ends a path in /', () => {
    assert.equal(accepted('https://corp.example/pub'), 'https://corp.example/pub/');
    assert.equal(accepted('https://corp.example/pub/'), 'https://corp.example/pub/');
  });

  it('takes pub.dartlang.org for pub.dev', () => {
    assert.equal(accepted('https://pub.dartlang.org'), PUB_DEV);
  });

  it('drops the scheme’s own port, as both Dart’s Uri and Node’s URL do', () => {
    assert.equal(accepted('https://corp.example:443/pub'), 'https://corp.example/pub/');
  });

  it('refuses what pub refuses: another scheme, no host, user info, a query or a fragment', () => {
    assert.match(refused('ftp://corp.example'), /https/u);
    assert.match(refused('corp.example'), /https/u);
    assert.match(refused('https://'), /./u);
    assert.match(refused('https://user:secret@corp.example'), /user name/u);
    assert.match(refused('https://user@corp.example'), /user name/u);
    assert.match(refused('https://corp.example/?q=1'), /query/u);
    assert.match(refused('https://corp.example/#x'), /fragment/u);
  });

  it('refuses what Node and Dart could read differently, so a check on one is a check on the other', () => {
    for (const text of [
      'https://corp.example\\pub',
      'https://corp.example/p ub',
      'https://corp.example/pub\t/',
      ' https://corp.example',
      'https://corp.example/pub\n',
      'https://corp.example./pub',
      'https://bücher.example/pub',
      'https://xn--bcher-kva.example./',
      'https://corp.example/pub/%2e%2e/other',
      'https://corp.example/pub/%2E%2E/other',
      'https://corp.example/pub%2fother',
      'https://corp.example/pub%5cother',
      'https://corp.example/pub/../other',
      'https://corp.example/./pub',
      'https://corp.example//pub',
      'https://corp.example:99999',
      'https://corp%2eexample',
      'https://[::1/',
    ]) {
      refused(text);
    }
  });

  it('never repeats the address it refuses, which may hold a password', () => {
    for (const text of [
      'https://user:hunter2@corp.example/pub',
      'ftp://hunter2.example',
      'https://hunter2.example/?token=hunter2',
    ]) {
      assert.ok(!refused(text).includes('hunter2'), text);
    }
  });

  it('refuses an address longer than any repository needs', () => {
    refused(`https://corp.example/${'a'.repeat(3000)}`);
  });
});
