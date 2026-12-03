/**
 * When `COMPOSER` names a manifest other than `composer.json`, every command would read and write
 * that file instead of the one this manager listed. It is the environment's doing, not a project's,
 * so it blocks every project.
 */
export function manifestOverrideReason(
  environment: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): string | undefined {
  const entry = Object.entries(environment).find(([key]) =>
    platform === 'win32' ? key.toUpperCase() === 'COMPOSER' : key === 'COMPOSER',
  );
  const value = entry?.[1]?.trim();

  if (!value) {
    return undefined;
  }

  const name = value.replaceAll('\\', '/').replace(/^(?:\.\/)+/u, '');

  return name === 'composer.json'
    ? undefined
    : `The COMPOSER environment variable names ${value}, so Composer would change that file instead of the composer.json listed here.`;
}

/** A package in both sections gives `--dev` or its absence no single right answer. */
export function ambiguousSectionsReason(name: string): string {
  return `${name} is declared in both require and require-dev, so a change cannot tell which to use. Keep it in one section in composer.json first.`;
}
