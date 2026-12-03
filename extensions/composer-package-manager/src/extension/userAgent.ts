/** Packagist asks every client to say who it is and how to reach whoever runs it. */
const CONTACT = 'community+composerpm@topmarksdevelopment.com';

export const PRODUCT = 'top-marks-composer-package-manager';

export function userAgent(version: string): string {
  return `${PRODUCT}/${version} (+mailto:${CONTACT})`;
}
