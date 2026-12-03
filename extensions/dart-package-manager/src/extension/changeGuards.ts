import type { DependencyReference, ProjectSummary } from '../shared/model';
import type { HostedSource } from './projects';
import type { InstalledSdks } from './updates';
import { flutterAllowsVersion, sdkAllowsVersion } from './updates';

/**
 * What is known of the Dart that would run a project's changes: its versions, or why it cannot be
 * used. Undefined until it has been asked, which is only in a trusted workspace.
 */
export type DartAvailability = InstalledSdks | { readonly reason: string };

/**
 * Why nothing in a project can be changed now, or undefined. Pub would refuse some of these itself,
 * but this says so before anything runs, and some it would not refuse: a file this view could not
 * read could not be checked after the change. `defaultRefused` is true while `PUB_HOSTED_URL` is one
 * pub refuses: pub's error would repeat its value, password included, so nothing is run.
 */
export function projectBlockReason(
  project: ProjectSummary,
  dart: DartAvailability | undefined,
  defaultRefused = false,
): string | undefined {
  if (defaultRefused) {
    return 'PUB_HOSTED_URL is not an address pub accepts, and pub would repeat its value, password included, in what it prints, so no pub command is run. The warning above says what is wrong with it.';
  }

  if (project.unread) {
    return 'Its pubspec.yaml could not be read, so nothing is changed here.';
  }

  if (project.lock.kind === 'unread') {
    return `${project.lock.relativePath} could not be read, so the result of a change could not be checked.`;
  }

  if (dart === undefined) {
    return undefined;
  }

  if ('reason' in dart) {
    return dart.reason;
  }

  const { flutter, sdk } = project.environment;

  if (sdk !== undefined && dart.dart !== undefined && sdkAllowsVersion(sdk, dart.dart) === false) {
    return `It declares Dart ${sdk}, and the Dart that would run the change is ${dart.dart}, so pub would refuse it.`;
  }

  if (
    project.flutter &&
    flutter !== undefined &&
    dart.flutter !== undefined &&
    flutterAllowsVersion(flutter, dart.flutter) === false
  ) {
    return `It declares Flutter ${flutter}, and the Flutter that would run the change is ${dart.flutter}, so pub would refuse it.`;
  }

  return undefined;
}

/**
 * Why one declaration cannot be changed from here, or undefined. Each is a case where `pub add`
 * would change more than the version, or where the declaration's version is not the constraint's
 * to decide:
 *
 * - a git, path or SDK dependency has no version to choose here, and `pub add` without its
 *   descriptor would move it to the default repository;
 * - an override, not the constraint, decides what is used;
 * - a hosted address pub would refuse cannot be passed back to it, and one whose repository is not
 *   known could not be kept;
 * - a package in both sections: `pub add name` moves the dev one into `dependencies`, and
 *   `pub add dev:name` refuses one in `dependencies` (seen with Dart 3.14.1).
 */
export function declarationBlockReason(
  reference: DependencyReference,
  source: HostedSource | undefined,
  declaredInBoth: boolean,
): string | undefined {
  switch (reference.source) {
    case 'git':
      return 'A git dependency is not changed from here: change it in pubspec.yaml.';
    case 'path':
      return 'A path dependency is not changed from here: change it in pubspec.yaml.';
    case 'sdk':
      return `A package of the ${reference.sdk ?? ''} SDK moves with the SDK and is not changed from here.`;
    case 'invalid':
      return 'It is declared in a way pub would refuse: change it in pubspec.yaml.';
    case 'hosted':
      break;
  }

  if (reference.overridden) {
    return 'It is overridden: the override, not the constraint, decides its version, so it is not changed from here.';
  }

  if (declaredInBoth) {
    return 'It is declared in both dependencies and dev_dependencies, and pub add would move or refuse it: change it in pubspec.yaml.';
  }

  if (source === undefined) {
    return 'The repository it comes from is not known, so it is not changed from here.';
  }

  return source.kind === 'refused'
    ? `Its hosted address is one pub would refuse (${source.reason}), so it is not changed from here.`
    : undefined;
}
