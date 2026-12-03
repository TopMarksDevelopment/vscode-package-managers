import type { Invocation } from '../../../../src/family/extension/commandRunner';
import { isValidModulePath, isValidVersion } from '../shared/names';

/**
 * What the manager asks Go to do, each one command in one project:
 *
 * - `get`: `go get -- module@version`, which resolves, so it can also move other requirements, the
 *   `go` line and the `toolchain` line (seen with Go 1.24.7);
 * - `drop`: `go mod edit -droprequire=module`, which removes the one requirement and nothing else,
 *   with no network (`go get module@none` removed a direct requirement that needed it, seen);
 * - `sum`: `go mod download all`, which writes `go.sum` and leaves `go.mod` as it was (seen), where
 *   `go mod tidy` would also have rewritten it.
 */
export type GoChange =
  | { readonly path: string; readonly type: 'drop' }
  | { readonly path: string; readonly type: 'get'; readonly version: string }
  | { readonly type: 'sum' };

function assertPath(path: string): void {
  if (!isValidModulePath(path)) {
    throw new Error(`"${path.slice(0, 64)}" is not a valid module path.`);
  }
}

function assertVersion(version: string): void {
  if (!isValidVersion(version)) {
    throw new Error(`"${version.slice(0, 64)}" is not a valid version.`);
  }
}

/**
 * The command for a change. A path and a version are checked again here, where they become
 * arguments, whatever validated them before: neither can start with `-`, hold a space, a quote or an
 * `@`. `--` ends the options of `go get` before the module.
 */
export function buildInvocation(executable: string, change: GoChange): Invocation {
  switch (change.type) {
    case 'get':
      assertPath(change.path);
      assertVersion(change.version);
      return { args: ['get', '--', `${change.path}@${change.version}`], command: executable };
    case 'drop':
      assertPath(change.path);
      return { args: ['mod', 'edit', `-droprequire=${change.path}`], command: executable };
    case 'sum':
      return { args: ['mod', 'download', 'all'], command: executable };
  }
}
