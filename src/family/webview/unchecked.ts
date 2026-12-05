import { formatCount } from '../text';
import type { NamedText } from './nameList';
import { namesInBrief } from './nameList';

export function distinct(values: readonly (string | undefined)[]): string[] {
  return [...new Set(values.filter((value): value is string => value !== undefined))];
}

/** A package some declaration of which could not be checked, with where and why. */
export interface UncheckedPackage {
  /** Another declaration of it, in the projects in view, was checked. */
  readonly checkedSomewhere: boolean;
  readonly gaps: readonly { readonly project: string; readonly reason: string }[];
  readonly name: string;
}

/**
 * What the Updates and Vulnerable tabs say was not checked. A package is checked declaration by
 * declaration, so one can be found vulnerable where it is pinned and be unchecked where it is a
 * range with no lock: it is then said to be checked in some projects and not in others, with the
 * projects, and never just "not checked" above a list that shows what was found for it.
 */
export function uncheckedNotices(
  packages: readonly UncheckedPackage[],
  about: 'updates' | 'vulnerabilities',
): NamedText[] {
  const nowhere = packages.filter((entry) => !entry.checkedSomewhere);
  const partly = packages.filter((entry) => entry.checkedSomewhere);
  const notices: NamedText[] = [];

  if (nowhere.length > 0) {
    notices.push({
      after: `. ${why(nowhere)}`,
      before: `${formatCount(nowhere.length, 'package was', 'packages were')} not checked for ${about}: `,
      key: `unchecked-${about}`,
      names: nowhere.map((entry) => entry.name),
    });
  }

  if (partly.length > 0) {
    const projects = partly.map((entry) => distinct(entry.gaps.map((gap) => gap.project)));

    notices.push({
      after: `. ${why(partly)}`,
      before: `${formatCount(partly.length, 'package was', 'packages were')} checked for ${about} in some projects and not in others. Not checked: `,
      // The full list names every project; the sentence, the first few of each package's.
      full: partly.map((entry, index) => `${entry.name} in ${(projects[index] ?? []).join(', ')}`),
      key: `unchecked-${about}-partly`,
      names: partly.map(
        (entry, index) => `${entry.name} in ${namesInBrief(projects[index] ?? [])}`,
      ),
      separator: '; ',
    });
  }

  return notices;
}

/** The one reason they share, as the host phrased it, or where each one's own is to be read. */
function why(packages: readonly UncheckedPackage[]): string {
  const reasons = distinct(packages.flatMap((entry) => entry.gaps.map((gap) => gap.reason)));

  return reasons.length === 1 && reasons[0] ? reasons[0] : `Each one’s details say why.`;
}
