/** A module proxy's operators ask every client to say who it is and how to reach whoever runs it. */
const CONTACT = 'community+gopm@topmarksdevelopment.com';

export const PRODUCT = 'top-marks-go-package-manager';

export function userAgent(version: string): string {
  return `${PRODUCT}/${version} (+mailto:${CONTACT})`;
}
