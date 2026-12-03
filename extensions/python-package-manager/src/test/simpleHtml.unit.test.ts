import assert from 'node:assert/strict';

import { assertFast } from '../../../../src/family/test/support/timing';
import { parseSimplePage } from '../extension/pypi';
import { parseSimpleHtml } from '../extension/simpleHtml';

describe('the HTML form of a Simple API page', () => {
  it('reads each anchor’s file, requires-python and yanked mark, as the scratch index and PyPI write them', () => {
    const page = parseSimpleHtml(
      [
        '<!DOCTYPE html><html><head><title>Links for alpha</title></head><body><h1>Links</h1>',
        '<a href="../../files/alpha-1.0.0-py3-none-any.whl#sha256=abc" data-requires-python="&gt;=3.8">alpha-1.0.0-py3-none-any.whl</a><br>',
        "<a data-yanked='broken &amp; withdrawn' href='https://files.example.test/a/alpha-1.1.0.tar.gz#sha256=def'>alpha-1.1.0.tar.gz</a>",
        '<A HREF=alpha-1.2.0-py3-none-any.whl data-yanked>x</A>',
        '<a href="/files/alpha%2D2.0.0.tar.gz?download=1">ignored text</a>',
        '</body></html>',
      ].join('\n'),
      100,
    );

    assert.deepEqual(page, {
      files: [
        { filename: 'alpha-1.0.0-py3-none-any.whl', 'requires-python': '>=3.8' },
        { filename: 'alpha-1.1.0.tar.gz', yanked: 'broken & withdrawn' },
        { filename: 'alpha-1.2.0-py3-none-any.whl', yanked: true },
        { filename: 'alpha-2.0.0.tar.gz' },
      ],
      truncated: false,
    });
    assert.deepEqual(
      parseSimplePage({ files: page.files }, 'alpha').versions.map((entry) => [
        entry.version,
        entry.wheel,
        entry.yanked,
        entry.requiresPython,
      ]),
      [
        ['2.0.0', false, false, undefined],
        ['1.2.0', true, true, undefined],
        ['1.1.0', false, true, undefined],
        ['1.0.0', true, false, '>=3.8'],
      ],
    );
  });

  it('reads nothing but anchors, and nothing of one that names no file', () => {
    const page = parseSimpleHtml(
      [
        '<abbr href="x-1.0.tar.gz">no</abbr><article href="y-1.0.tar.gz"></article>',
        '<a>no address</a><a href="">empty</a><a href="folder/">a folder</a><a\thref="t-1.0.tar.gz">tab</a>',
        '<script>var a = "<a href=\'s-1.0.tar.gz\'>";</script>',
        '<a href="unclosed-1.0.tar.gz"',
      ].join(''),
      100,
    );

    // A script's text is not parsed as script, only scanned for anchors like the rest of the page:
    // what it yields is a file name, which is all an anchor can ever be here.
    assert.deepEqual(
      page.files.map((file) => file.filename),
      ['t-1.0.tar.gz', 's-1.0.tar.gz'],
    );
  });

  it('keeps a file name as text, whatever it holds, and no attribute it was not asked for', () => {
    const [file] = parseSimpleHtml(
      '<a href="https://u:pw@evil.example.test/p/%3Cimg%20src=x%3E.whl" onclick="alert(1)" data-requires-python="&lt;script&gt;" download>x</a>',
      10,
    ).files;

    assert.deepEqual(file, { filename: '<img src=x>.whl', 'requires-python': '<script>' });
    // Neither is a version or a specifier, so nothing of it reaches a listing.
    assert.deepEqual(parseSimplePage({ files: [file] }, 'alpha').versions, []);
  });

  it('stops at the number of anchors it was given, and says the page was cut', () => {
    const many = '<a href="alpha-1.0.tar.gz">a</a>'.repeat(50);

    assert.deepEqual(
      [parseSimpleHtml(many, 10).files.length, parseSimpleHtml(many, 10).truncated],
      [10, true],
    );
    assert.equal(parseSimpleHtml(many, 50).truncated, false);
  });

  it('reads a hostile page in time that grows with its length', () => {
    const pages = [
      '<a '.repeat(200_000),
      `<a href="${'x'.repeat(1_000_000)}`,
      `<a ${'"'.repeat(500_000)}`,
      `<a ${"a='".repeat(200_000)}`,
      `${'<'.repeat(1_000_000)}a href=x>`,
      `<a href=${'&amp;'.repeat(200_000)}>`,
      `<a ${'x=y '.repeat(200_000)}>`,
      `<a${' '.repeat(1_000_000)}href="a-1.0.tar.gz">`,
    ];

    for (const [index, page] of pages.entries()) {
      assertFast(`hostile page ${String(index)}`, () => parseSimpleHtml(page, 100_000), 1500);
    }
  });
});
