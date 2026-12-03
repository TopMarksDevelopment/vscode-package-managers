import type { KeyValueState } from './announcements';
import { recordAnnouncements } from './announcements';

export interface PackageUpdate {
  readonly id: string;
  readonly version: string;
}

export type UpdateNotificationChoice = 'disable' | 'show' | undefined;

export interface StartupUpdateCheck {
  readonly disable: () => PromiseLike<void>;
  readonly findUpdates: () => Promise<readonly PackageUpdate[]>;
  readonly notify: (message: string) => PromiseLike<UpdateNotificationChoice>;
  readonly showUpdates: () => PromiseLike<void>;
  /** Workspace state: what was announced depends on the workspace's projects. */
  readonly state: KeyValueState;
}

export const ANNOUNCED_UPDATES_KEY = 'topMarksNuGetPackageManager.announcedUpdates';

/**
 * Notifies only when an update exists that has not been announced before. Updates the user has
 * already seen and chosen not to take would otherwise interrupt every launch.
 */
export async function announceNewUpdates(check: StartupUpdateCheck): Promise<void> {
  const updates = await check.findUpdates();

  if (!(await recordAnnouncements(check.state, ANNOUNCED_UPDATES_KEY, updates.map(updateKey)))) {
    return;
  }

  const choice = await check.notify(updateMessage(updates));

  if (choice === 'show') {
    await check.showUpdates();
  } else if (choice === 'disable') {
    await check.disable();
  }
}

export function updateMessage(updates: readonly PackageUpdate[]): string {
  const [only] = updates;
  return updates.length === 1 && only
    ? `A NuGet package update is available: ${only.id} ${only.version}.`
    : `${String(updates.length)} NuGet package updates are available.`;
}

function updateKey(update: PackageUpdate): string {
  return `${update.id.toLowerCase()}@${update.version.toLowerCase()}`;
}
