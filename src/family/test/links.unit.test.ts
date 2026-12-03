import assert from 'node:assert/strict';

import { httpLinkOf } from '../extension/links';

describe('httpLinkOf', () => {
  it('keeps an http or https address as written, trimmed', () => {
    assert.equal(httpLinkOf('https://example.test/a?b=c#d'), 'https://example.test/a?b=c#d');
    assert.equal(httpLinkOf('  http://example.test/ '), 'http://example.test/');
  });

  it('drops every other scheme, text that is not an address, and anything but a string', () => {
    for (const value of [
      'javascript:alert(1)',
      'JAVASCRIPT:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'file:///etc/passwd',
      'vbscript:x',
      'ftp://example.test/',
      '//example.test/',
      'example.test',
      '',
      undefined,
      null,
      7,
      {},
      ['https://example.test/'],
      `https://example.test/${'a'.repeat(2048)}`,
    ]) {
      assert.equal(httpLinkOf(value), undefined, String(value).slice(0, 40));
    }
  });
});
