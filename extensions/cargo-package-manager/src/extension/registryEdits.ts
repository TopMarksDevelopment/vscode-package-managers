import { lstat } from 'node:fs/promises';
import path from 'node:path';

import { MAX_CONFIG_CHARACTERS } from './config';
import {
  FileTransaction,
  readEditableText,
  writeRefusal,
} from '../../../../src/family/extension/fileWrites';
import { envNameOf } from './sources';
import { addTable, removeTable } from './tomlEdit';
import type { RegistrySource } from '../shared/model';
import { isValidRegistryName } from '../shared/names';

/**
 * Adding a registry to, and removing one from, a workspace's `.cargo/config.toml`: the edits no
 * stable Cargo command makes. Never the user's own configuration, which is what decides where a
 * token goes. See the design's "Editing what Cargo has no command for".
 */

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const MAX_ADDRESS = 2048;

/** The `index` to write for what the user typed, or why not. A reason never repeats the address. */
export function registryIndexValue(
  address: string,
): { readonly value: string } | { readonly reason: string } {
  const typed = address.trim();
  const rest = typed.startsWith('sparse+') ? typed.slice('sparse+'.length) : typed;

  if (typed.length === 0 || typed.length > MAX_ADDRESS) {
    return { reason: 'Enter the address of a sparse index, such as https://example.com/index/.' };
  }

  if (typed.startsWith('registry+') || /^(?:ssh|git):/iu.test(rest) || rest.endsWith('.git')) {
    return {
      reason:
        'That is a Git index, which this view does not add: it cannot look in one. Add it in .cargo/config.toml yourself.',
    };
  }

  let url: URL;

  try {
    url = new URL(rest);
  } catch {
    return { reason: 'Enter the address of a sparse index, such as https://example.com/index/.' };
  }

  if (url.username !== '' || url.password !== '') {
    return {
      reason:
        'The address has a user name or password in it, so it is not used. A token belongs in the environment or your own Cargo configuration.',
    };
  }

  if (url.search !== '' || url.hash !== '' || rest.includes('?') || rest.includes('#')) {
    return { reason: 'The address has a query or a fragment, so it is not used.' };
  }

  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
    return {
      reason:
        'Use an https:// address (or http:// to this machine). A token is never sent over plain HTTP.',
    };
  }

  const href = url.href.endsWith('/') ? url.href : `${url.href}/`;

  // The address as the URL parser wrote it is ASCII; anything that would need escaping in a TOML
  // string is refused rather than escaped.
  if (!/^[!-~]+$/u.test(href) || /["\\]/u.test(href) || /["\\\s]/u.test(rest)) {
    return { reason: 'The address has a character this view does not write.' };
  }

  return { value: `sparse+${href}` };
}

/**
 * Why a registry of this name may not be added, or undefined. Cargo keys a token by the registry's
 * name, so a name anything already declares, or the environment gives a token, an index or a
 * provider, is refused: adding it here would send that token to the address typed. Cargo's
 * `credentials.toml` is not read by this view, so a token stored there for a name nothing declares
 * cannot be seen; that is said in the design.
 */
export function addRefusal(options: {
  readonly environment: NodeJS.ProcessEnv;
  /** `.cargo/config` (no extension) is in the folder, which Cargo reads instead of `config.toml`. */
  readonly legacyConfig: boolean;
  readonly name: string;
  readonly sources: readonly RegistrySource[];
}): string | undefined {
  const { environment, name, sources } = options;

  if (!isValidRegistryName(name)) {
    return 'A registry name starts with a letter or _, then letters, digits, - or _, at most 64, and is not crates-io.';
  }

  if (sources.some((source) => source.role !== 'default' && source.name === name)) {
    return `A registry or source named ${name} is already declared where these projects' Cargo reads; choose another name.`;
  }

  const variable = envNameOf(name).replace(/_TOKEN$/u, '');

  for (const suffix of ['TOKEN', 'INDEX', 'CREDENTIAL_PROVIDER']) {
    if (environment[`${variable}_${suffix}`] !== undefined) {
      return `${variable}_${suffix} is set in the environment, so Cargo would use it for a registry named ${name}; choose another name.`;
    }
  }

  if (options.legacyConfig) {
    return 'That folder has a .cargo/config file, which Cargo reads instead of .cargo/config.toml, so nothing is added there. Add the registry to that file yourself.';
  }

  return undefined;
}

/** Why a Sources row's registry may not be removed here, or undefined. */
export function removeRefusal(
  source: RegistrySource,
  sources: readonly RegistrySource[],
): string | undefined {
  if (source.role !== 'registry' || source.file === undefined) {
    return 'Only a registry a workspace file declares can be removed here; your own configuration is yours to edit.';
  }

  if (source.usedBy.length > 0) {
    return `Used by ${source.usedBy.join(', ')}: Cargo would no longer find their dependencies on it.`;
  }

  if (sources.some((other) => other.replacedBy === source.name)) {
    return `crates.io is replaced by ${source.name}: remove that replacement first.`;
  }

  return undefined;
}

/** The rows with Remove marked on each registry a workspace file declares, and why not now. */
export function withRemoval(sources: readonly RegistrySource[]): RegistrySource[] {
  return sources.map((source) => {
    if (source.role !== 'registry' || source.file === undefined) {
      return source;
    }

    const reason = removeRefusal(source, sources);

    return { ...source, removable: true, ...(reason ? { removeBlockedReason: reason } : {}) };
  });
}

/** Whether the folder has `.cargo/config`, which Cargo reads in place of `.cargo/config.toml`. */
export async function legacyConfigExists(folder: string): Promise<boolean> {
  try {
    await lstat(path.join(folder, '.cargo', 'config'));
    return true;
  } catch {
    return false;
  }
}

interface WriteOptions {
  readonly hasUnsavedChanges: (fsPath: string) => boolean;
  readonly workspaceFolders: readonly string[];
}

/** Adds `[registries.name]` to `.cargo/config.toml` in the folder, creating the file if needed. */
export async function addRegistry(
  options: WriteOptions & {
    readonly folder: string;
    readonly name: string;
    readonly value: string;
  },
): Promise<void> {
  const target = path.join(options.folder, '.cargo', 'config.toml');

  await edit(target, options, (text) =>
    addTable(text, ['registries', options.name], [['index', options.value]], MAX_CONFIG_CHARACTERS),
  );
}

/** Removes `[registries.name]` from the workspace file that declares it. */
export async function removeRegistry(
  options: WriteOptions & { readonly location: string; readonly name: string },
): Promise<void> {
  await edit(options.location, options, (text) =>
    removeTable(text, ['registries', options.name], MAX_CONFIG_CHARACTERS),
  );
}

async function edit(
  target: string,
  options: WriteOptions,
  change: (text: string) => ReturnType<typeof addTable>,
): Promise<void> {
  const refusal = await writeRefusal(target, options.workspaceFolders, options.hasUnsavedChanges);

  if (refusal) {
    throw new Error(refusal);
  }

  const result = change((await readEditableText(target, MAX_CONFIG_CHARACTERS)) ?? '');

  if (!result.ok) {
    throw new Error(`${path.basename(target)} was not changed: ${result.reason}.`);
  }

  const transaction = new FileTransaction();

  try {
    await transaction.write(target, result.text);
  } catch (error) {
    await transaction.restore();
    throw error;
  }
}
