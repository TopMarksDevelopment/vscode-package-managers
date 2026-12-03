import { LOCAL_HOSTS } from '../../../../src/family/extension/localHosts';
import { NO_PLACE, placeOfSource } from '../../../../src/family/extension/sourcePlace';
import type { RegistrySource } from '../shared/model';
import { normaliseRegistry, parseNpmrc } from './npmrc';
import { hasNpmrcKey, MAX_NPMRC_CHARACTERS, removeNpmrcKey, setNpmrcValue } from './npmrcEdit';
import type { WorkspaceFiles } from './projects';
import type { LoadedRegistryConfig } from './registryConfig';

const SCOPE = /^@[a-z0-9~][a-z0-9._~-]*$/u;

/**
 * The rows of the Sources tab. A registry is described by its host and by whether a credential is
 * set for it; its address is not sent, because a path can hold a token and the name of the row
 * (its scope) is what tells two registries on one host apart.
 */
export function describeRegistrySources(loaded: LoadedRegistryConfig): RegistrySource[] {
  return loaded.config.declarations().map(({ key, origin, scope, url }) => ({
    hasCredential: loaded.config.hasCredentialFor(url),
    key,
    origin: origin
      ? {
          editable: origin === loaded.target,
          label: loaded.labels.get(origin) ?? origin,
          uri: origin,
        }
      : { editable: false, label: 'Built in' },
    place: placeOfSource(url) ?? NO_PLACE,
    ...(scope ? { scope } : {}),
  }));
}

/** The `.npmrc` key that routes a scope, or the default registry when there is no scope. */
export function registryKey(scope: string | undefined): string {
  return scope ? `${scope}:registry` : 'registry';
}

export function validateScope(value: string): string | undefined {
  return value === '' || SCOPE.test(value)
    ? undefined
    : 'A scope starts with @ and uses lowercase letters, digits, dots, dashes or underscores, such as @corp.';
}

/**
 * A registry address that is safe to write down: HTTPS (or plain HTTP only to this machine, since
 * credentials are never sent over it) and carrying no credentials of its own.
 */
export function validateRegistryUrl(value: string): string | undefined {
  const registry = normaliseRegistry(value);

  if (!registry) {
    return 'Enter an http(s) URL that has no user name or password in it.';
  }

  return registry.startsWith('https://') || LOCAL_HOSTS.has(new URL(registry).hostname)
    ? undefined
    : 'Use an https:// address. Credentials are never sent over plain HTTP.';
}

/** npm writes registry URLs with a trailing slash. */
export function registryValue(url: string): string {
  return `${normaliseRegistry(url) ?? url}/`;
}

export async function registryIsDeclared(
  files: WorkspaceFiles,
  target: string,
  key: string,
): Promise<boolean> {
  const text = await files.readText(target);
  return text !== undefined && hasNpmrcKey(text, key);
}

/** Sets a registry in `target`, refusing a file with unsaved editor changes. */
export async function saveRegistry(
  files: WorkspaceFiles,
  target: string,
  key: string,
  url: string,
): Promise<void> {
  await assertWritable(files, target);
  const value = registryValue(url);
  const { body, mark } = await readForEdit(files, target);
  const updated = setNpmrcValue(body, key, value);

  if (parseNpmrc(updated, {}).entries.get(key) !== value) {
    throw new Error('The edit did not produce the expected .npmrc, so nothing was written.');
  }

  await files.writeText(target, mark + updated);
}

/** Removes a registry's line from `target`. Credentials written for its host are left alone. */
export async function deleteRegistry(
  files: WorkspaceFiles,
  target: string,
  key: string,
): Promise<boolean> {
  await assertWritable(files, target);
  const { body, mark } = await readForEdit(files, target);
  const { removed, text } = removeNpmrcKey(body, key);

  if (removed) {
    await files.writeText(target, mark + text);
  }

  return removed;
}

/**
 * The file's text, read strictly so that every line the edit does not own is written back byte for
 * byte, and a file that cannot be read stops the edit rather than reading as empty (which would
 * replace it, credentials and all, with the one registry line). A byte-order mark is kept apart, so
 * the key on the first line is read as npm reads it, and put back.
 */
async function readForEdit(
  files: WorkspaceFiles,
  target: string,
): Promise<{ readonly body: string; readonly mark: string }> {
  const text = (await files.readEditableText(target, MAX_NPMRC_CHARACTERS)) ?? '';
  const mark = text.startsWith('\ufeff') ? '\ufeff' : '';

  return { body: text.slice(mark.length), mark };
}

/**
 * The family writer's refusal: a link (it is not a file here), a file whose folder is, once links
 * are followed, outside every workspace folder (a write through a linked folder would land in a file
 * of the user's own), or a file with unsaved editor changes.
 */
async function assertWritable(files: WorkspaceFiles, target: string): Promise<void> {
  const refusal = await files.writeRefusal(target);

  if (refusal) {
    throw new Error(refusal);
  }
}
