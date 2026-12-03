/**
 * WCAG 2.2 contrast arithmetic, as defined in the "relative luminance" and "contrast ratio"
 * glossary entries and success criteria 1.4.3, 1.4.6 and 1.4.11. Kept free of any DOM so the
 * contrast audit and its tests share one implementation.
 */

export interface Rgba {
  /** 0 to 1. */
  readonly a: number;
  /** 0 to 255 for each channel. */
  readonly b: number;
  readonly g: number;
  readonly r: number;
}

/**
 * Reads what `getComputedStyle` and VS Code's theme variables produce: `rgb()`, `rgba()`, hex, and
 * `color(srgb …)`, which is how the browser reports the result of `color-mix()`.
 */
export function parseColor(text: string): Rgba | undefined {
  const value = text.trim().toLowerCase();
  const hex = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/u.exec(value)?.[1];

  if (hex) {
    const full = hex.length <= 4 ? [...hex].map((digit) => digit + digit).join('') : hex;
    const channel = (index: number): number => parseInt(full.slice(index * 2, index * 2 + 2), 16);

    return {
      a: full.length === 8 ? channel(3) / 255 : 1,
      b: channel(2),
      g: channel(1),
      r: channel(0),
    };
  }

  const functional = /^rgba?\(([^)]+)\)$/u.exec(value)?.[1];

  if (functional) {
    const parts = functional.split(/[\s,/]+/u).filter(Boolean);
    const numbers = parts.map((part) =>
      part.endsWith('%') ? (parseFloat(part) / 100) * 255 : parseFloat(part),
    );
    const [r, g, b] = numbers;
    const alpha = parts[3];

    if (r === undefined || g === undefined || b === undefined || [r, g, b].some(Number.isNaN)) {
      return undefined;
    }

    return {
      a:
        alpha === undefined ? 1 : alpha.endsWith('%') ? parseFloat(alpha) / 100 : parseFloat(alpha),
      b,
      g,
      r,
    };
  }

  const srgb = /^color\(srgb\s+([^)]+)\)$/u.exec(value)?.[1];

  if (srgb) {
    const [channels = '', alpha] = srgb.split('/').map((part) => part.trim());
    const [r, g, b] = channels.split(/\s+/u).map((part) => parseFloat(part) * 255);

    if (r === undefined || g === undefined || b === undefined || [r, g, b].some(Number.isNaN)) {
      return undefined;
    }

    return {
      a:
        alpha === undefined ? 1 : alpha.endsWith('%') ? parseFloat(alpha) / 100 : parseFloat(alpha),
      b,
      g,
      r,
    };
  }

  return value === 'transparent' ? { a: 0, b: 0, g: 0, r: 0 } : undefined;
}

/** `top` laid over an opaque `bottom`: the colour the eye gets, which is what has to be measured. */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const mix = (over: number, under: number): number => over * top.a + under * (1 - top.a);

  return {
    a: 1,
    b: mix(top.b, bottom.b),
    g: mix(top.g, bottom.g),
    r: mix(top.r, bottom.r),
  };
}

function linear(channel: number): number {
  const c = channel / 255;

  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function relativeLuminance(color: Rgba): number {
  return 0.2126 * linear(color.r) + 0.7152 * linear(color.g) + 0.0722 * linear(color.b);
}

export function contrastRatio(first: Rgba, second: Rgba): number {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);

  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export type Kind = 'component' | 'text';

export interface Verdict {
  readonly aa: boolean;
  /** Absent for a component: success criterion 1.4.6 is about text only. */
  readonly aaa: boolean | undefined;
  readonly large: boolean;
}

/**
 * Large text is at least 18pt (24px), or 14pt (about 18.66px) in bold. Components and graphical
 * objects need 3:1 (1.4.11) and have no enhanced level.
 */
export function judge(ratio: number, kind: Kind, fontSizePx = 16, fontWeight = 400): Verdict {
  const large = kind === 'text' && (fontSizePx >= 24 || (fontSizePx >= 18.66 && fontWeight >= 700));

  if (kind === 'component') {
    return { aa: ratio >= 3, aaa: undefined, large: false };
  }

  return { aa: ratio >= (large ? 3 : 4.5), aaa: ratio >= (large ? 4.5 : 7), large };
}
