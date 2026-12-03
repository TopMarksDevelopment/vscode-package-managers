/** crates.io's crawler policy asks every client to say who it is and how to reach whoever runs it. */
const CONTACT = 'community+cargopm@topmarksdevelopment.com';

export const PRODUCT = 'top-marks-cargo-package-manager';

export function userAgent(version: string): string {
  return `${PRODUCT}/${version} (+mailto:${CONTACT})`;
}
