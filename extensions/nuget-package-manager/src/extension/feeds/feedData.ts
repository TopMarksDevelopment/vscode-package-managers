import type {
  PackageDeprecation,
  PackageVulnerability,
  VulnerabilitySeverity,
} from '../../shared/model';

/** Narrowing helpers for untrusted feed data. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function asText(value: unknown, maxLength = 4000): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }

  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLength) : undefined;
}

export function optional<Key extends string, Value>(
  key: Key,
  value: Value | undefined,
): Partial<Record<Key, Value>> {
  return value === undefined ? {} : ({ [key]: value } as Record<Key, Value>);
}

export function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Authors and owners arrive as either a string or an array of strings. */
export function asNameList(value: unknown): string | undefined {
  if (Array.isArray(value)) {
    const names = value.map((name) => asText(name, 200)).filter((name) => name !== undefined);
    return names.length > 0 ? names.join(', ') : undefined;
  }

  return asText(value, 1000);
}

export function asTags(value: unknown): string[] {
  const tags = Array.isArray(value)
    ? value.map((tag) => asText(tag, 100))
    : (asText(value) ?? '').split(/[\s,]+/u);
  return tags.filter((tag): tag is string => tag !== undefined && tag.length > 0).slice(0, 50);
}

/** Keeps absolute http(s) links only, so feed data can never inject another URL scheme. */
export function asLink(value: unknown): string | undefined {
  const text = asText(value, 2000);

  if (!text) {
    return undefined;
  }

  try {
    const url = new URL(text);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.toString() : undefined;
  } catch {
    return undefined;
  }
}

export function asHttpsLink(value: unknown): string | undefined {
  const link = asLink(value);
  return link?.startsWith('https:') ? link : undefined;
}

const SEVERITIES: readonly VulnerabilitySeverity[] = ['low', 'moderate', 'high', 'critical'];

/** NuGet encodes severity as 0 (low) to 3 (critical). */
export function parseVulnerabilities(value: unknown): PackageVulnerability[] {
  return asArray(value).flatMap((entry): PackageVulnerability[] => {
    const record = asRecord(entry);

    if (!record) {
      return [];
    }

    const rawSeverity = record.severity;
    const index =
      typeof rawSeverity === 'string' || typeof rawSeverity === 'number'
        ? Number(rawSeverity)
        : NaN;
    const advisoryUrl = asLink(record.advisoryUrl);
    return [
      {
        severity: SEVERITIES[index] ?? 'unknown',
        ...(advisoryUrl ? { advisoryUrl } : {}),
      },
    ];
  });
}

export function parseDeprecation(value: unknown): PackageDeprecation | undefined {
  const record = asRecord(value);

  if (!record) {
    return undefined;
  }

  const reasons = asArray(record.reasons)
    .map((reason) => asText(reason, 100))
    .filter((reason): reason is string => reason !== undefined);
  const message = asText(record.message);
  const alternate = asRecord(record.alternatePackage);
  const alternateId = asText(alternate?.id, 100);
  const alternateRange = asText(alternate?.range, 100);

  return {
    reasons: reasons.length > 0 ? reasons : ['Other'],
    ...(message ? { message } : {}),
    ...(alternateId
      ? {
          alternatePackage: {
            id: alternateId,
            ...(alternateRange && alternateRange !== '*' ? { range: alternateRange } : {}),
          },
        }
      : {}),
  };
}

export const SEVERITY_ORDER: Readonly<Record<VulnerabilitySeverity, number>> = {
  critical: 4,
  high: 3,
  low: 1,
  moderate: 2,
  unknown: 0,
};
