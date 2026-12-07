export function formatCount(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

/**
 * How many names a sentence shows before the rest are only counted. A workspace can name hundreds,
 * and a sentence, notification or confirmation that names them all buries what it says. The view
 * keeps the full list behind "Show all" (`webview/nameList.ts`); the host's messages have no such
 * control, so they say the first few and how many more.
 */
export const NAMES_SHOWN = 5;

/** The names for a sentence: all of them when there are few, else the first and how many more. */
export function namesInBrief(
  names: readonly string[],
  separator = ', ',
  shown = NAMES_SHOWN,
): string {
  if (names.length <= shown) {
    return names.join(separator);
  }

  return `${names.slice(0, shown).join(separator)} and ${String(names.length - shown)} more`;
}
