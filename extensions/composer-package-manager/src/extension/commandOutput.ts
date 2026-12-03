import { maskAddresses } from '../../../../src/family/extension/sourcePlace';

const ESCAPE = String.fromCharCode(27);
const ANSI = new RegExp(`${ESCAPE}\\[[0-9;]*[A-Za-z]`, 'gu');

/** What sits before the `@` of a URL, which is where Composer's own messages can carry a token. */
const URL_CREDENTIALS = /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/]*@/giu;

const SUMMARY_LINES = 8;
const SUMMARY_TAIL = 6;
const SUMMARY_CHARS = 800;

/**
 * A deprecation notice of PHP's or Composer's own code: `Deprecation Notice:` is Composer's format,
 * `Deprecated:` and `PHP Deprecated:` are PHP's. Composer 2.7 prints some on every run under PHP 8.4
 * and later, and what a notice says is about Composer, not about what the user asked it to do.
 */
const PHP_DEPRECATION = /^\s*(?:PHP\s+)?(?:Deprecated|Deprecation Notice):/iu;

export function stripAnsi(text: string): string {
  return text.replace(ANSI, '');
}

/**
 * The output without its deprecation notices, for choosing which line says why something failed.
 * Warnings and notices that are not deprecations stay, since Composer uses them for what it wants
 * the user to read. The log keeps everything.
 */
export function withoutPhpDeprecations(text: string): string {
  return text
    .split(/\r?\n/u)
    .filter((line) => !PHP_DEPRECATION.test(line))
    .join('\n');
}

/** What is left once the notices go, or the output itself when there was nothing else to say. */
export function withoutNoticesUnlessAlone(text: string): string {
  const kept = withoutPhpDeprecations(text);

  return kept.trim() === '' ? text : kept;
}

/** The first line with something on it, shortened, for a reason that has to fit in a sentence. */
export function firstLine(text: string, limit = 200): string {
  const line =
    stripAnsi(text)
      .split(/\r?\n/u)
      .map((candidate) => candidate.trim())
      .find((candidate) => candidate !== '') ?? '';

  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line;
}

/** Nothing Composer prints is logged or shown with a credential in a URL. */
export function redactCredentials(text: string): string {
  return text.replace(URL_CREDENTIALS, '$1***@');
}

/**
 * Composer's own account of why it refused, for a notification: from the headline of the first
 * problem on when it printed one, else the last lines. It is shortened, but never reworded.
 */
export function summarizeFailure(output: string): string {
  const lines = maskAddresses(stripAnsi(redactCredentials(withoutNoticesUnlessAlone(output))))
    .split(/\r?\n/u)
    .map((line) => line.trimEnd())
    .filter((line) => line.trim() !== '');
  const problem = lines.findIndex((line) => /^\s*Problem \d+/u.test(line));
  const start = Math.max(problem - 1, 0);
  const picked =
    problem >= 0 ? lines.slice(start, start + SUMMARY_LINES) : lines.slice(-SUMMARY_TAIL);
  const summary = picked.join('\n');

  return summary.length > SUMMARY_CHARS ? `${summary.slice(0, SUMMARY_CHARS - 1)}…` : summary;
}

/**
 * Composer's explanation as one run of sentences. A notification collapses line breaks, so each
 * line becomes a sentence of its own: list dashes go, a heading takes a colon and a line with no
 * stop gets one.
 */
export function readableLines(text: string): string {
  return text
    .split(/\r?\n/u)
    .map((line) => line.trim().replace(/^-\s+/u, ''))
    .filter((line) => line !== '')
    .map((line) =>
      /^Problem \d+$/u.test(line) ? `${line}:` : /[.:!?…]$/u.test(line) ? line : `${line}.`,
    )
    .join(' ');
}

/**
 * Whether Composer refused because a package is held at its locked version by a partial update; see
 * the design's account of a package held back. It is `fixed to … by a partial update` on one line,
 * both as words. It is not a pattern with a lazy run between them, which takes the square of a long
 * line of repeats, and Composer repeats what the composer.json it ran in says.
 */
export function heldByPartialUpdate(output: string): boolean {
  return stripAnsi(output)
    .split('\n')
    .some((line) => {
      const held = wordAt(line, 'fixed to ', 0, false);

      return held >= 0 && wordAt(line, 'by a partial update', held + 'fixed to '.length, true) >= 0;
    });
}

/** Where `phrase` first starts a word at or after `from`, and ends one too when `whole` says so. */
function wordAt(line: string, phrase: string, from: number, whole: boolean): number {
  const isWord = (character: string | undefined): boolean =>
    character !== undefined && /\w/u.test(character);

  for (let at = line.indexOf(phrase, from); at >= 0; at = line.indexOf(phrase, at + 1)) {
    if (!isWord(line[at - 1]) && (!whole || !isWord(line[at + phrase.length]))) {
      return at;
    }
  }

  return -1;
}
