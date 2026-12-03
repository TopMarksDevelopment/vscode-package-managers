import type {
  InstalledPackage,
  PackageVulnerability,
  VulnerabilitySeverity,
} from '../../shared/model';
import { formatCount } from '../../../../../src/family/text';
import { countAdvisories } from '../../shared/vulnerabilities';
import { SEVERITY_ORDER } from '../feeds/feedData';
import type { KeyValueState } from './announcements';
import { recordAnnouncements } from './announcements';
import { highestVulnerabilitySeverity } from './installedPackages';

/** An installed version that its feed reports as having known vulnerabilities. */
export interface VulnerablePackage {
  readonly advisories: number;
  readonly id: string;
  readonly severity: VulnerabilitySeverity;
  readonly version: string;
}

/** An installed package whose feed cannot report vulnerabilities, so it was not checked. */
export interface UncheckedPackage {
  readonly feedName: string;
  readonly id: string;
}

export interface SecurityFindings {
  readonly unchecked: readonly UncheckedPackage[];
  readonly vulnerable: readonly VulnerablePackage[];
}

/** `error` is for advisories that call for action now; both levels keep the same actions. */
export type SecurityAlertLevel = 'error' | 'warning';
export type SecurityNotificationChoice = 'disable' | 'show' | undefined;

export interface StartupSecurityCheck {
  readonly disable: () => PromiseLike<void>;
  readonly findings: () => Promise<SecurityFindings>;
  readonly notify: (
    message: string,
    level: SecurityAlertLevel,
  ) => PromiseLike<SecurityNotificationChoice>;
  readonly now: () => number;
  readonly showVulnerable: () => PromiseLike<void>;
  /** Workspace state: what was announced depends on the workspace's projects. */
  readonly state: KeyValueState;
}

export interface LocalFeedReminderCheck {
  /** Days between reminders; zero or less turns the reminder off. */
  readonly days: number;
  readonly disable: () => PromiseLike<void>;
  readonly findUnchecked: () => Promise<readonly UncheckedPackage[]>;
  readonly notify: (message: string) => PromiseLike<SecurityNotificationChoice>;
  readonly now: () => number;
  readonly showDetails: () => PromiseLike<void>;
  readonly state: KeyValueState;
}

export const ANNOUNCED_VULNERABILITIES_KEY = 'topMarksNuGetPackageManager.announcedVulnerabilities';
export const LOCAL_FEED_REMINDER_KEY = 'topMarksNuGetPackageManager.localFeedReminderAt';

const DAY_MS = 24 * 60 * 60 * 1000;
const LISTED_NAMES = 3;

/**
 * One entry per installed version, even when it is referenced from several projects. Feeds report
 * the same advisories for a version wherever it is installed, so the first install speaks for all.
 */
export function findVulnerablePackages(packages: readonly InstalledPackage[]): VulnerablePackage[] {
  return packages
    .flatMap((installedPackage) => {
      const byVersion = new Map<
        string,
        { version: string; vulnerabilities: readonly PackageVulnerability[] }
      >();

      for (const install of installedPackage.installs) {
        const version = install.reference.version ?? '';
        const key = version.toLowerCase();

        if (install.vulnerabilities.length > 0 && !byVersion.has(key)) {
          byVersion.set(key, { version, vulnerabilities: install.vulnerabilities });
        }
      }

      return [...byVersion.values()].flatMap(({ version, vulnerabilities }) => {
        const severity = highestVulnerabilitySeverity(vulnerabilities);
        return severity
          ? [
              {
                advisories: countAdvisories(vulnerabilities),
                id: installedPackage.id,
                severity,
                version,
              },
            ]
          : [];
      });
    })
    .sort(
      (left, right) =>
        SEVERITY_ORDER[right.severity] - SEVERITY_ORDER[left.severity] ||
        left.id.localeCompare(right.id, undefined, { sensitivity: 'base' }),
    );
}

export function findUncheckedPackages(packages: readonly InstalledPackage[]): UncheckedPackage[] {
  return packages.flatMap((installedPackage) =>
    installedPackage.advisoriesUnavailableFrom
      ? [{ feedName: installedPackage.advisoriesUnavailableFrom, id: installedPackage.id }]
      : [],
  );
}

/**
 * Notifies only when a vulnerability exists that has not been announced before, but unlike the
 * update check it surfaces as a warning or error, because a known vulnerability is not optional
 * maintenance.
 */
export async function announceNewVulnerabilities(check: StartupSecurityCheck): Promise<void> {
  const { unchecked, vulnerable } = await check.findings();
  const isNew = await recordAnnouncements(
    check.state,
    ANNOUNCED_VULNERABILITIES_KEY,
    vulnerable.map(vulnerabilityKey),
  );

  if (!isNew) {
    return;
  }

  if (unchecked.length > 0) {
    // The alert already told the user about the gap, so the reminder's clock starts afresh.
    await check.state.update(LOCAL_FEED_REMINDER_KEY, check.now());
  }

  const choice = await check.notify(
    vulnerabilityMessage(vulnerable, unchecked),
    alertLevel(vulnerable),
  );

  if (choice === 'show') {
    await check.showVulnerable();
  } else if (choice === 'disable') {
    await check.disable();
  }
}

/**
 * Local folders report no vulnerability data, so packages installed from them are silently
 * unchecked. The first sighting only starts the clock: a reminder the moment the setting is turned
 * on, or the moment a local package appears, would be a notification nobody asked for yet.
 */
export async function remindAboutUncheckedPackages(check: LocalFeedReminderCheck): Promise<void> {
  if (!(check.days > 0)) {
    return;
  }

  const unchecked = await check.findUnchecked();

  if (unchecked.length === 0) {
    await check.state.update(LOCAL_FEED_REMINDER_KEY, undefined);
    return;
  }

  const now = check.now();
  const stored = check.state.get(LOCAL_FEED_REMINDER_KEY);
  // A stored time in the future (the clock moved back) would otherwise silence the reminder.
  const last =
    typeof stored === 'number' && Number.isFinite(stored) && stored <= now ? stored : undefined;

  if (last === undefined) {
    await check.state.update(LOCAL_FEED_REMINDER_KEY, now);
    return;
  }

  if (now - last < check.days * DAY_MS) {
    return;
  }

  await check.state.update(LOCAL_FEED_REMINDER_KEY, now);
  const choice = await check.notify(reminderMessage(unchecked));

  if (choice === 'show') {
    await check.showDetails();
  } else if (choice === 'disable') {
    await check.disable();
  }
}

export function vulnerabilityMessage(
  vulnerable: readonly VulnerablePackage[],
  unchecked: readonly UncheckedPackage[],
): string {
  const [only] = vulnerable;
  const worst = only?.severity ?? 'unknown';
  const summary =
    vulnerable.length === 1 && only
      ? `${only.id} ${only.version} has ${formatCount(only.advisories, 'known vulnerability', 'known vulnerabilities')} (most severe: ${severityWord(worst)}).`
      : `${String(vulnerable.length)} installed package versions have known vulnerabilities (most severe: ${severityWord(worst)}): ${listNames(vulnerable.map((entry) => entry.id))}.`;
  const gap =
    unchecked.length > 0
      ? ` ${formatCount(unchecked.length, 'package')} from local folders could not be checked.`
      : '';

  return `Security: ${summary}${gap}`;
}

export function reminderMessage(unchecked: readonly UncheckedPackage[]): string {
  const feeds = listNames([...new Set(unchecked.map((entry) => entry.feedName))]);
  return `${formatCount(unchecked.length, 'installed package comes', 'installed packages come')} from local package folders (${feeds}), which report no vulnerability data. Check their dependencies for known vulnerabilities yourself.`;
}

function alertLevel(vulnerable: readonly VulnerablePackage[]): SecurityAlertLevel {
  const worst = vulnerable[0]?.severity;
  return worst === 'critical' || worst === 'high' ? 'error' : 'warning';
}

/** A new advisory or a higher severity changes the key, so it is announced again. */
function vulnerabilityKey(entry: VulnerablePackage): string {
  return `${entry.id.toLowerCase()}@${entry.version.toLowerCase()}:${entry.severity}:${String(entry.advisories)}`;
}

function severityWord(severity: VulnerabilitySeverity): string {
  return severity === 'unknown' ? 'unrated' : severity;
}

function listNames(names: readonly string[]): string {
  const shown = names.slice(0, LISTED_NAMES).join(', ');
  return names.length > LISTED_NAMES
    ? `${shown} and ${String(names.length - LISTED_NAMES)} more`
    : shown;
}
