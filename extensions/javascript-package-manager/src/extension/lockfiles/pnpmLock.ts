import type { YamlNode } from './indentedYaml';
import { readIndentedYaml } from './indentedYaml';
import type { LockfileReader } from './reader';

const SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies'] as const;
const TOP_LEVEL = new Set(['importers', 'specifiers', ...SECTIONS]);

/**
 * `pnpm-lock.yaml`, which lists each project (an "importer") with what it asked for and what it got.
 * Lockfile 9 and 6 write `specifier` and `version` under each dependency; version 5 writes them in
 * two maps side by side. A workspace of one project has no `importers`: its sections are at the top.
 */
export function readPnpmLock(text: string): LockfileReader | undefined {
  const tree = readIndentedYaml(text, { depth: 5, topLevel: TOP_LEVEL });
  const importers = tree.children.get('importers')?.children;

  if (!importers && !SECTIONS.some((section) => tree.children.has(section))) {
    return undefined;
  }

  return {
    resolve(projectPath, name, range) {
      const importer = importers ? importers.get(projectPath || '.') : tree;

      return importer ? versionIn(importer, name, range) : undefined;
    },
  };
}

function versionIn(importer: YamlNode, name: string, range: string): string | undefined {
  for (const section of SECTIONS) {
    const entry = importer.children.get(section)?.children.get(name);

    if (!entry) {
      continue;
    }

    // An entry made for another range is the lockfile of a manifest that has since been edited.
    const specifier =
      entry.children.get('specifier')?.value ??
      importer.children.get('specifiers')?.children.get(name)?.value;

    if (specifier !== undefined && specifier !== range) {
      return undefined;
    }

    const raw = entry.children.get('version')?.value ?? entry.value;

    return raw === undefined ? undefined : plainVersion(raw);
  }

  return undefined;
}

/**
 * The version alone: pnpm appends the peers a copy was resolved with, in parentheses (lockfile 6
 * and 9) or after an underscore (5), and writes an alias as `name@version`, with a leading `/` before
 * lockfile 9.
 */
export function plainVersion(raw: string): string {
  let version = raw.split('(')[0] as string;

  if (version.startsWith('/')) {
    version = version.slice(1);
  }

  const at = version.lastIndexOf('@');

  if (at > 0) {
    version = version.slice(at + 1);
  }

  return version.split('_')[0] as string;
}
