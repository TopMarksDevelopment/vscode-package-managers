import type { Invocation } from '../../../../src/family/extension/commandRunner';
import type { DependencySection } from '../shared/model';
import { isValidPackageName, isValidVersion } from '../shared/names';
import { normalizeHostedUrl } from './hostedUrl';

/**
 * One pub command a change is made of. `add` writes `^version` in the section the package is (to
 * be) declared in, at the repository its declaration names; `remove` and `upgrade` name one
 * package, so `upgrade` never moves every package.
 */
export type PubChange =
  | {
      /** The repository its declaration names, normalised; absent for the default repository. */
      readonly hostedUrl?: string;
      readonly name: string;
      readonly section: DependencySection;
      readonly type: 'add';
      readonly version: string;
    }
  | { readonly name: string; readonly type: 'remove' }
  | { readonly name: string; readonly type: 'upgrade' };

/**
 * What a hosted address inside a descriptor may hold: an address `normalizeHostedUrl` writes, with
 * nothing that YAML's flow syntax reads (a quote, a brace, a bracket, a comma, a `#` or a space).
 * An IPv6 host is refused, since its brackets are flow syntax.
 */
const DESCRIPTOR_URL = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:\/[A-Za-z0-9._~%-]+)*\/?$/u;

/**
 * The arguments for one change, run by the given Dart's full path. Every value is checked here
 * again, whatever made the plan: a package name by pub's rule (so nothing reads as an option or a
 * second descriptor), a version by pub_semver's, and a hosted address as one pub accepts and that
 * is already in its normalised form. `--no-example` is on every command, so `example/` is never
 * resolved too, and `--` comes before the package, so nothing after it is an option.
 */
export function buildInvocation(executable: string, change: PubChange): Invocation {
  if (!isValidPackageName(change.name)) {
    throw new Error('That is not a package name pub accepts, so nothing was run.');
  }

  switch (change.type) {
    case 'remove':
    case 'upgrade':
      return {
        args: ['pub', change.type, '--no-example', '--', change.name],
        command: executable,
      };
    case 'add':
      break;
  }

  if (!isValidVersion(change.version)) {
    throw new Error('That is not a version pub accepts, so nothing was run.');
  }

  const constraint = `^${change.version}`;
  const prefix = change.section === 'dev_dependencies' ? 'dev:' : '';
  let descriptor = constraint;

  if (change.hostedUrl !== undefined) {
    const normalized = normalizeHostedUrl(change.hostedUrl);

    if (
      normalized.kind !== 'url' ||
      normalized.url !== change.hostedUrl ||
      !DESCRIPTOR_URL.test(change.hostedUrl)
    ) {
      throw new Error(
        'The repository its declaration names is an address that is not passed to pub, so nothing was run.',
      );
    }

    descriptor = `{hosted: ${change.hostedUrl}, version: '${constraint}'}`;
  }

  return {
    args: ['pub', 'add', '--no-example', '--', `${prefix}${change.name}:${descriptor}`],
    command: executable,
  };
}
