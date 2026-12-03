/** How the extension names itself, so an index can see what is asking and how to reach its maintainers. */
const CONTACT = 'community+pypm@topmarksdevelopment.com';

export const PRODUCT = 'top-marks-python-package-manager';

export function userAgent(version: string): string {
  return `${PRODUCT}/${version} (+mailto:${CONTACT})`;
}
