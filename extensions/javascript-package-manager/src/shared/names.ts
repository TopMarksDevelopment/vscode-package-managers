const PACKAGE_NAME = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*$/u;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,99}$/u;
const MAX_NAME = 214;

/**
 * npm's rules for new package names. Names are also passed to package-manager commands, so the
 * pattern deliberately excludes everything a shell or an option parser could treat specially.
 */
export function isValidPackageName(name: string): boolean {
  return name.length <= MAX_NAME && PACKAGE_NAME.test(name);
}

/** A concrete registry version, or a dist-tag such as `latest`; never a range or a URL. */
export function isValidVersion(version: string): boolean {
  return VERSION.test(version);
}
