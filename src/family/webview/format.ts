import type { Severity } from '../severity';
import { SEVERITY_ORDER } from '../severity';

export function formatDownloads(count: number): string {
  const units: [number, string][] = [
    [1e9, 'B'],
    [1e6, 'M'],
    [1e3, 'K'],
  ];

  for (const [size, suffix] of units) {
    if (count >= size) {
      return `${(count / size).toFixed(count >= size * 10 ? 0 : 1).replace(/\.0$/u, '')}${suffix}`;
    }
  }

  return String(count);
}

export function formatDate(value: string): string {
  return /^\d{4}-\d{2}-\d{2}/u.test(value) ? value.slice(0, 10) : value;
}

export type { Severity };

export function severityLabel(severity: Severity): string {
  return severity === 'unknown'
    ? 'Vulnerable'
    : `${severity[0]?.toUpperCase()}${severity.slice(1)} severity`;
}

export { SEVERITY_ORDER };

export function highestSeverity(severities: Iterable<Severity>): Severity | undefined {
  const present = new Set(severities);

  return SEVERITY_ORDER.find((severity) => present.has(severity));
}

/** What a warning says about its most severe advisory; with several, it says "most severe". */
export function highestSeverityLabel(severity: Severity, count: number): string {
  return count > 1 && severity !== 'unknown'
    ? `Most severe: ${severity[0]?.toUpperCase()}${severity.slice(1)}`
    : severityLabel(severity);
}

/**
 * A project's name, with its path only where another project has the same name. The path used to be
 * a hover on the name, which a keyboard cannot reach; it is said in the text, and only when the name
 * alone would not tell two projects apart.
 */
export function projectLabel(
  project: { readonly name: string; readonly relativePath: string },
  projects: readonly { readonly name: string }[],
): string {
  return projects.filter((other) => other.name === project.name).length > 1
    ? `${project.name} (${project.relativePath})`
    : project.name;
}
