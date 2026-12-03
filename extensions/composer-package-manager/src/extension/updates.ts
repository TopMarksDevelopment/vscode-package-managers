import type { UpdateRoute } from '../shared/model';
import { parseConstraint, satisfies } from './constraints';
import type { ParsedVersion } from './versions';
import { compareVersions, isPrerelease, parseVersion } from './versions';

/**
 * The highest release newer than the baseline, as Packagist spelled it. Pre-releases are offered
 * only when asked for or when the baseline already is one, patch releases count as stable, and dev
 * branches never parse as releases, so they are never offered. Whether the update fits the declared
 * constraint is a separate question (see `updateRoute`): an update outside it is still an update.
 */
export function findUpdate(
  baseline: string,
  releases: readonly { readonly version: string }[],
  includePrerelease: boolean,
): string | undefined {
  const current = parseVersion(baseline);

  if (!current) {
    return undefined;
  }

  const allowPrerelease = includePrerelease || isPrerelease(current);
  let best: { readonly parsed: ParsedVersion; readonly text: string } | undefined;

  for (const release of releases) {
    const parsed = parseVersion(release.version);

    if (
      parsed &&
      (allowPrerelease || !isPrerelease(parsed)) &&
      compareVersions(parsed, current) > 0 &&
      (!best || compareVersions(parsed, best.parsed) > 0)
    ) {
      best = { parsed, text: release.version };
    }
  }

  return best?.text;
}

interface Assessment {
  readonly outside: boolean;
  readonly route: UpdateRoute;
}

function assess(constraint: string, update: string, baseline: string): Assessment {
  const range = parseConstraint(constraint);
  const target = parseVersion(update);

  if (!range || !target) {
    return { outside: false, route: 'unknown' };
  }

  if (!satisfies(target, range)) {
    return { outside: true, route: 'constraint' };
  }

  const current = parseVersion(baseline);

  return {
    outside: false,
    route: isPrerelease(target) && !(current && isPrerelease(current)) ? 'constraint' : 'lock',
  };
}

/** Which command makes the update; see the design's account of what "update" means. */
export function updateRoute(constraint: string, update: string, baseline: string): UpdateRoute {
  return assess(constraint, update, baseline).route;
}

/** What to tell the user about an update before anything runs; nothing for one that only moves the lock. */
export function updateNote(
  constraint: string,
  update: string,
  baseline: string,
): string | undefined {
  const { outside, route } = assess(constraint, update, baseline);

  if (route === 'unknown') {
    return `Could not compare ${update} with ${constraint}, so it may need a new constraint.`;
  }

  if (route === 'lock') {
    return undefined;
  }

  return outside
    ? `Needs a new constraint: ${update} is outside ${constraint}.`
    : `Needs a new constraint: Composer locks a pre-release such as ${update} only when the constraint names one.`;
}

/** Whether two spellings are one release, so `v1.2.3` is `1.2.3`; anything else is compared as text. */
export function sameVersion(left: string, right: string): boolean {
  const a = parseVersion(left);
  const b = parseVersion(right);

  return a && b ? compareVersions(a, b) === 0 : left === right;
}
