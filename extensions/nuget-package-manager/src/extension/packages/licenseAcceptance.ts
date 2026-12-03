import { toErrorMessage } from '../../../../../src/family/extension/sourcePlace';
import type { PackageVersionMetadata } from '../feeds/packageFeed';
import type { AggregatedPackage } from '../feeds/packageFeedService';
import { parseVersion, versionsEqual } from './nugetVersion';

export interface LicenseRequest {
  readonly id: string;
  readonly version: string;
}

/**
 * What the user agrees to. Expressions and license URLs can be compared between versions; an
 * embedded license file cannot without downloading the package, so accepting one covers only the
 * version it came with.
 */
export type LicenseTerms =
  | { readonly expression: string; readonly kind: 'expression' }
  | { readonly kind: 'url'; readonly url: string }
  | { readonly kind: 'file' };

export interface AcceptedLicense {
  readonly terms: LicenseTerms;
  readonly version: string;
}

/** Accepted licenses by lowercase package ID. */
export type AcceptedLicenses = Readonly<Record<string, AcceptedLicense>>;

export type LicenseCheck =
  | { readonly kind: 'notRequired' }
  | { readonly kind: 'required'; readonly request: LicenseRequest; readonly terms: LicenseTerms }
  | { readonly kind: 'unknown'; readonly reason: string; readonly request: LicenseRequest };

export interface LicensePrompt {
  readonly confirmLabel: string;
  readonly detail: string;
  readonly message: string;
}

export const ACCEPTED_LICENSES_KEY = 'topMarksNuGetPackageManager.acceptedLicenses';

/** nuget.org's per-version page for a license file embedded in the package. */
const NUGET_ORG_LICENSE_FILE = /^https:\/\/www\.nuget\.org\/packages\/[^/]+\/[^/]+\/license$/iu;

/**
 * Asks the feeds whether each version requires license acceptance. A version whose metadata cannot be
 * read is reported as unknown rather than treated as not requiring acceptance: the prompt is the
 * only point at which the user accepts the terms, so it must fail closed.
 */
export async function checkLicenses(
  requests: readonly LicenseRequest[],
  getPackage: (id: string) => Promise<AggregatedPackage>,
): Promise<LicenseCheck[]> {
  return Promise.all(
    requests.map(async (request): Promise<LicenseCheck> => {
      try {
        return classify(request, await getPackage(request.id));
      } catch (error) {
        return {
          kind: 'unknown',
          reason: toErrorMessage(error),
          request,
        };
      }
    }),
  );
}

/**
 * Asks about licenses not yet accepted, licenses whose terms changed since they were accepted, and
 * licenses that could not be checked. Undefined means nothing needs the user's agreement.
 */
export function licensePrompt(
  checks: readonly LicenseCheck[],
  accepted: AcceptedLicenses,
): LicensePrompt | undefined {
  const required = checks.flatMap((check) =>
    check.kind === 'required' && !isAccepted(check, accepted) ? [check] : [],
  );
  const unknown = checks.flatMap((check) => (check.kind === 'unknown' ? [check] : []));
  const changed = required.filter((check) => accepted[check.request.id.toLowerCase()]);

  if (required.length === 0 && unknown.length === 0) {
    return undefined;
  }

  const lines = [
    ...required.map((check) => {
      const label = `${check.request.id} ${check.request.version}: ${describeTerms(check.terms)}`;
      const previous = accepted[check.request.id.toLowerCase()];

      if (!previous) {
        return label;
      }

      return check.terms.kind === 'file' && previous.terms.kind === 'file'
        ? `${label} (you accepted the file in ${previous.version}; files cannot be compared between versions)`
        : `${label} (changed from ${describeTerms(previous.terms)}, accepted for ${previous.version})`;
    }),
    ...unknown.map(
      (check) =>
        `${check.request.id} ${check.request.version}: the license could not be checked (${check.reason})`,
    ),
  ];
  const consequences = [
    required.length > 0 ? 'By continuing you accept these license terms.' : undefined,
    unknown.length > 0
      ? 'Continue only if you have reviewed the licenses that could not be checked.'
      : undefined,
  ].filter((line): line is string => line !== undefined);

  return {
    confirmLabel: required.length > 0 ? 'Accept' : 'Continue',
    detail: `${lines.join('\n')}\n\n${consequences.join(' ')}`,
    message:
      unknown.length > 0
        ? 'Some package licenses could not be checked.'
        : changed.length > 0
          ? changed.length === 1 && required.length === 1
            ? 'A package license has changed since you accepted it.'
            : 'Package licenses have changed since you accepted them.'
          : required.length === 1
            ? 'This package requires license acceptance.'
            : 'These packages require license acceptance.',
  };
}

/** Records every license the user has just agreed to, replacing what each package had before. */
export function rememberLicenses(
  accepted: AcceptedLicenses,
  checks: readonly LicenseCheck[],
): AcceptedLicenses {
  const next: Record<string, AcceptedLicense> = { ...accepted };

  for (const check of checks) {
    if (check.kind === 'required') {
      next[check.request.id.toLowerCase()] = {
        terms: check.terms,
        version: check.request.version,
      };
    }
  }

  return next;
}

/** Stored acceptances are user data from an earlier version; anything malformed is ignored. */
export function readAcceptedLicenses(value: unknown): AcceptedLicenses {
  if (typeof value !== 'object' || value === null) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, AcceptedLicense] =>
        isRecord(entry[1]) && typeof entry[1].version === 'string' && isTerms(entry[1].terms),
    ),
  );
}

function isAccepted(
  check: Extract<LicenseCheck, { kind: 'required' }>,
  accepted: AcceptedLicenses,
): boolean {
  const previous = accepted[check.request.id.toLowerCase()];

  if (!previous) {
    return false;
  }

  const current = check.terms;
  const earlier = previous.terms;

  switch (current.kind) {
    case 'expression':
      return earlier.kind === 'expression' && earlier.expression === current.expression;
    case 'url':
      return earlier.kind === 'url' && earlier.url === current.url;
    case 'file': {
      const version = parseVersion(check.request.version);
      const acceptedVersion = parseVersion(previous.version);
      return (
        earlier.kind === 'file' &&
        version !== undefined &&
        acceptedVersion !== undefined &&
        versionsEqual(version, acceptedVersion)
      );
    }
  }
}

function classify(request: LicenseRequest, aggregated: AggregatedPackage): LicenseCheck {
  const target = parseVersion(request.version);
  const metadata = aggregated.versions.find(
    (candidate) => target && versionsEqual(candidate.parsed, target),
  )?.metadata;

  if (!metadata) {
    return {
      kind: 'unknown',
      reason:
        aggregated.errors.join(' ') ||
        `${request.version} was not found on any enabled package source`,
      request,
    };
  }

  return metadata.requireLicenseAcceptance
    ? { kind: 'required', request, terms: licenseTerms(metadata) }
    : { kind: 'notRequired' };
}

function licenseTerms(metadata: PackageVersionMetadata): LicenseTerms {
  if (metadata.licenseExpression) {
    return { expression: metadata.licenseExpression, kind: 'expression' };
  }

  // A package with no license information at all is treated like a file: nothing to compare.
  if (
    metadata.licenseFile ||
    !metadata.licenseUrl ||
    NUGET_ORG_LICENSE_FILE.test(metadata.licenseUrl)
  ) {
    return { kind: 'file' };
  }

  return { kind: 'url', url: metadata.licenseUrl };
}

function describeTerms(terms: LicenseTerms): string {
  switch (terms.kind) {
    case 'expression':
      return terms.expression;
    case 'url':
      return terms.url;
    case 'file':
      return 'the license file in the package';
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isTerms(value: unknown): value is LicenseTerms {
  return (
    isRecord(value) &&
    ((value.kind === 'expression' && typeof value.expression === 'string') ||
      (value.kind === 'url' && typeof value.url === 'string') ||
      value.kind === 'file')
  );
}
