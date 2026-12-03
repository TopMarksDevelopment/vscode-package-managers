import assert from 'node:assert/strict';

import { composite, contrastRatio, judge, parseColor, relativeLuminance } from './support/wcag';
import type { Rgba } from './support/wcag';

const color = (text: string): Rgba => {
  const parsed = parseColor(text);
  assert.ok(parsed, text);
  return parsed;
};

describe('WCAG contrast arithmetic', () => {
  it('gives black on white the maximum ratio of 21 and a colour against itself 1', () => {
    assert.equal(contrastRatio(color('#000'), color('#ffffff')), 21);
    assert.equal(contrastRatio(color('#767676'), color('#767676')), 1);
  });

  it('matches the published luminance of the sRGB primaries and the 0.04045 knee', () => {
    assert.equal(relativeLuminance(color('rgb(255, 0, 0)')), 0.2126);
    assert.equal(relativeLuminance(color('rgb(0, 255, 0)')), 0.7152);
    assert.equal(relativeLuminance(color('rgb(0, 0, 255)')), 0.0722);
    // 10/255 is 0.0392, below the knee, so it is divided by 12.92 rather than raised to 2.4.
    assert.ok(Math.abs(relativeLuminance(color('rgb(10, 10, 10)')) - 10 / 255 / 12.92) < 1e-12);
  });

  it('knows #767676 is the lightest grey that reaches 4.5:1 on white', () => {
    const white = color('#fff');

    assert.ok(contrastRatio(color('#767676'), white) >= 4.5);
    assert.ok(contrastRatio(color('#777777'), white) < 4.5);
  });

  it('reads the color(srgb) form the browser gives color-mix() results, with its alpha', () => {
    assert.deepEqual(parseColor('color(srgb 0.5 0.25 1)'), { a: 1, b: 255, g: 63.75, r: 127.5 });
    assert.equal(parseColor('color(srgb 0 0 0 / 0.4)')?.a, 0.4);
    assert.equal(parseColor('color(srgb 1 1)'), undefined);
    assert.equal(parseColor('color(display-p3 1 1 1)'), undefined);
  });

  it('reads hex, rgb and rgba, and composites transparency over the real background first', () => {
    assert.deepEqual(color('#ff000080'), { a: 128 / 255, b: 0, g: 0, r: 255 });
    assert.deepEqual(color('rgba(0, 0, 0, 0.5)'), { a: 0.5, b: 0, g: 0, r: 0 });
    assert.equal(parseColor('not a colour'), undefined);

    const half = composite(color('rgba(0, 0, 0, 0.5)'), color('#fff'));

    assert.deepEqual(half, { a: 1, b: 127.5, g: 127.5, r: 127.5 });
  });

  it('applies 4.5:1 and 7:1 to text, 3:1 and 4.5:1 to large text, and 3:1 to components', () => {
    assert.deepEqual(judge(4.5, 'text', 13), { aa: true, aaa: false, large: false });
    assert.deepEqual(judge(4.49, 'text', 13), { aa: false, aaa: false, large: false });
    assert.deepEqual(judge(7, 'text', 13), { aa: true, aaa: true, large: false });
    assert.deepEqual(judge(3, 'text', 24), { aa: true, aaa: false, large: true });
    assert.deepEqual(judge(4.5, 'text', 19, 700), { aa: true, aaa: true, large: true });
    assert.equal(judge(4.5, 'text', 19, 400).large, false);
    assert.deepEqual(judge(3, 'component'), { aa: true, aaa: undefined, large: false });
    assert.deepEqual(judge(2.9, 'component'), { aa: false, aaa: undefined, large: false });
  });
});
