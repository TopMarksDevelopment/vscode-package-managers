import type { LockfileReader } from './reader';

/**
 * `bun.lock`: JSON that allows a comma before a closing bracket. `workspaces` lists each project by
 * folder and name, and `packages` the installed copies by name, with a copy only one workspace uses
 * under `<workspace name>/<name>`. Each entry starts with the package as `name@version`.
 * (`bun.lockb`, the binary format before Bun 1.2, is not read.)
 */
export function readBunLock(text: string): LockfileReader | undefined {
  let lock: unknown;

  try {
    lock = JSON.parse(withoutTrailingCommas(text));
  } catch {
    return undefined;
  }

  const workspaces = recordAt(lock, 'workspaces');
  const packages = recordAt(lock, 'packages');

  if (!workspaces || !packages) {
    return undefined;
  }

  return {
    resolve(projectPath, name) {
      const owner = recordAt(workspaces, projectPath)?.name;
      const candidates =
        projectPath === '' || typeof owner !== 'string' ? [name] : [`${owner}/${name}`, name];

      for (const key of candidates) {
        const identity = identityAt(packages, key);

        if (identity !== undefined) {
          return identity.slice(identity.lastIndexOf('@') + 1);
        }
      }

      return undefined;
    },
  };
}

/** An own property that is an object; the lockfile's keys are names, so `__proto__` is just one. */
function recordAt(value: unknown, key: string): Record<string, unknown> | undefined {
  const found =
    typeof value === 'object' && value !== null && Object.hasOwn(value, key)
      ? (value as Record<string, unknown>)[key]
      : undefined;

  return typeof found === 'object' && found !== null && !Array.isArray(found)
    ? (found as Record<string, unknown>)
    : undefined;
}

/** `name@version`, the first element of a package's entry, which is a list. */
function identityAt(packages: Record<string, unknown>, key: string): string | undefined {
  const entry = Object.hasOwn(packages, key) ? packages[key] : undefined;
  const identity = Array.isArray(entry) ? (entry as unknown[])[0] : undefined;

  return typeof identity === 'string' && identity.lastIndexOf('@') > 0 ? identity : undefined;
}

/** Removes each comma that is followed only by white space and a closing bracket, outside strings. */
function withoutTrailingCommas(text: string): string {
  let result = '';
  let inString = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] as string;

    if (inString) {
      result += char;

      if (char === '\\') {
        result += text[index + 1] ?? '';
        index += 1;
      } else if (char === '"') {
        inString = false;
      }
    } else if (char === ',' && /^\s*[}\]]/u.test(text.slice(index + 1, index + 64))) {
      continue;
    } else {
      result += char;
      inString = char === '"';
    }
  }

  return result;
}
