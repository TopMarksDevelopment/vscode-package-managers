/** How the extension names itself, so a repository can see what is asking and how to reach its maintainers. */
export const PRODUCT = 'top-marks-dart-package-manager';
const CONTACT = 'mailto:community+dartpm@topmarksdevelopment.com';

export function userAgent(version: string): string {
  return `${PRODUCT}/${version} (+${CONTACT})`;
}
