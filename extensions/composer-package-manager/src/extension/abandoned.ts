/** `abandoned` is `true`, or the name of the package that replaces the abandoned one. */
export function abandonedNotice(abandoned: string | true): string {
  return abandoned === true
    ? 'Abandoned; no replacement is suggested.'
    : `Abandoned; use ${abandoned} instead.`;
}
