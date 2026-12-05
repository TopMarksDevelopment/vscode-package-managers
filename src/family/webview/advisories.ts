import { formatCount } from '../text';
import { renderAdvisoryNotice } from './disclosure';
import type { DisclosureOptions } from './disclosure';
import { el, link } from './dom';
import { highestSeverity, SEVERITY_ORDER, severityLabel } from './format';
import type { Severity } from './format';
import { renderNamedText } from './nameList';
import { badge } from './packageRow';

/** One advisory as a manager knows it. The first of `id` and `advisoryUrl` that is set says which. */
export interface InstalledVulnerability {
  readonly advisoryUrl?: string | undefined;
  readonly cve?: string | undefined;
  readonly id?: string | undefined;
  readonly severity: Severity;
  readonly title?: string | undefined;
}

/** What one project declares of the package, and the advisories that cover the version it has. */
export interface InstalledVersion {
  readonly projectName: string;
  readonly version: string;
  readonly vulnerabilities: readonly InstalledVulnerability[];
}

export interface InstalledAdvisoriesOptions extends DisclosureOptions {
  readonly installs: readonly InstalledVersion[];
  /** Says which version the advisories are about: "locked" or "installed". */
  readonly noun: string;
}

const identity = (vulnerability: InstalledVulnerability): string =>
  vulnerability.id ??
  vulnerability.advisoryUrl ??
  `${vulnerability.severity}:${vulnerability.title ?? ''}`;

/**
 * The advisories that cover the versions a package is installed at, one entry each with where. They
 * are about what is installed, not the version chosen in the picker, so they stay while another is
 * browsed. The warning says how severe the worst is, in words and in its colour, without opening.
 */
export function renderInstalledAdvisories(
  options: InstalledAdvisoriesOptions,
): HTMLElement | undefined {
  const affected = options.installs.flatMap((install) =>
    install.vulnerabilities.map((vulnerability) => ({ install, vulnerability })),
  );

  if (affected.length === 0) {
    return undefined;
  }

  const entries = [
    ...new Map(
      affected.map(({ vulnerability }) => [identity(vulnerability), vulnerability]),
    ).entries(),
  ].sort(
    ([leftKey, left], [rightKey, right]) =>
      SEVERITY_ORDER.indexOf(left.severity) - SEVERITY_ORDER.indexOf(right.severity) ||
      leftKey.localeCompare(rightKey),
  );
  const versions = new Set(affected.map(({ install }) => install.version));
  const severity = highestSeverity(entries.map(([, vulnerability]) => vulnerability.severity));

  return renderAdvisoryNotice({
    count: entries.length,
    items: entries.map(([key, vulnerability]) =>
      el(
        'li',
        {},
        badge(severityLabel(vulnerability.severity), `vulnerable ${vulnerability.severity}`),
        ' ',
        link(vulnerability.title ?? 'Advisory', vulnerability.advisoryUrl),
        vulnerability.cve ? ` ${vulnerability.cve}` : undefined,
        ...renderNamedText({
          before: ': ',
          key: `${options.key}:${key}`,
          names: [
            ...new Set(
              affected
                .filter((entry) => identity(entry.vulnerability) === key)
                .map(({ install }) => `${install.version} in ${install.projectName}`),
            ),
          ],
        }),
      ),
    ),
    key: options.key,
    onToggle: options.onToggle,
    open: options.open,
    severity: severity ?? 'unknown',
    summary:
      versions.size === 1
        ? `The ${options.noun} version has known vulnerabilities.`
        : `The ${options.noun} versions have known vulnerabilities.`,
  });
}

/** For a version picked in the details rather than installed: the same warning, about that version. */
export function renderVersionAdvisories(
  options: DisclosureOptions & {
    readonly items: readonly HTMLElement[];
    readonly severities: readonly Severity[];
    readonly version: string;
  },
): HTMLElement | undefined {
  const severity = highestSeverity(options.severities);

  return severity
    ? renderAdvisoryNotice({
        count: options.items.length,
        items: options.items,
        key: options.key,
        onToggle: options.onToggle,
        open: options.open,
        severity,
        summary: `Version ${options.version} has ${formatCount(options.items.length, 'known vulnerability', 'known vulnerabilities')}.`,
      })
    : undefined;
}
