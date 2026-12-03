import type { PackageDeprecation } from '../shared/model';

export function describeDeprecation(deprecation: PackageDeprecation): string {
  const alternative = deprecation.alternatePackage
    ? ` Use ${deprecation.alternatePackage.id} instead.`
    : '';
  return `Deprecated: ${deprecation.reasons.join(', ')}.${alternative}`;
}
