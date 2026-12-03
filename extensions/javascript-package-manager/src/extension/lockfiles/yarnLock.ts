import { readIndentedYaml } from './indentedYaml';
import type { LockfileReader } from './reader';

/**
 * `yarn.lock`, either classic (version 1: `name@range:` then `  version "1.2.3"`) or Berry
 * (`__metadata:` first, then YAML). Both key each entry by the descriptors that resolve to it, and
 * a descriptor is the package's name and the range its dependent wrote, so the entry for a
 * dependency is found by the range in the project's own `package.json`, whatever folder it is in.
 */
export function readYarnLock(text: string): LockfileReader | undefined {
  const versions = /^__metadata:/mu.test(text) ? readBerry(text) : readClassic(text);

  return versions.size === 0
    ? undefined
    : {
        resolve: (_projectPath, name, range) =>
          // Berry adds the `npm:` protocol to a plain range; an alias or a protocol already has it.
          versions.get(`${name}@${range}`) ?? versions.get(`${name}@npm:${range}`),
      };
}

function readBerry(text: string): Map<string, string> {
  const versions = new Map<string, string>();

  for (const [key, entry] of readIndentedYaml(text, { depth: 2 }).children) {
    const version = entry.children.get('version')?.value;

    if (key !== '__metadata' && version !== undefined) {
      for (const descriptor of key.split(',')) {
        versions.set(descriptor.trim(), version);
      }
    }
  }

  return versions;
}

function readClassic(text: string): Map<string, string> {
  const versions = new Map<string, string>();
  let descriptors: string[] = [];

  for (const line of text.split(/\r?\n/u)) {
    if (line === '' || line.startsWith('#')) {
      continue;
    }

    if (!line.startsWith(' ')) {
      descriptors = line.endsWith(':')
        ? line
            .slice(0, -1)
            .split(',')
            .map((descriptor) => descriptor.trim().replace(/^"(.*)"$/u, '$1'))
        : [];
      continue;
    }

    const version = /^ {2}version "([^"]*)"$/u.exec(line)?.[1];

    if (version !== undefined) {
      for (const descriptor of descriptors) {
        versions.set(descriptor, version);
      }
    }
  }

  return versions;
}
