/** How the extension names itself, so Maven Central can see what is asking and how to reach its maintainers. */
const CONTACT = 'community+mavenpm@topmarksdevelopment.com';

export const PRODUCT = 'top-marks-maven-package-manager';

export function userAgent(version: string): string {
  return `${PRODUCT}/${version} (+mailto:${CONTACT})`;
}
