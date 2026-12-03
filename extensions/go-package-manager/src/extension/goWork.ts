import type { GoReplacement } from './goMod';
import {
  GO_VERSION,
  isNameable,
  MAX_GO_MOD_CHARACTERS,
  MAX_REPLACEMENTS,
  MAX_UNKNOWN,
  once,
  oneWord,
  push,
  readReplacement,
  TOOLCHAIN,
} from './goMod';
import { GoReadError, readStatements } from './goSyntax';

/** More modules than any real workspace; a repository chooses how many it names. */
export const MAX_USES = 1000;
const MAX_USE_PATH = 1024;

export interface GoWork {
  readonly goVersion?: string;
  readonly replaces: readonly GoReplacement[];
  readonly toolchain?: string;
  readonly unknownDirectives: readonly string[];
  /**
   * The folders `use` names, as written. They are the repository's text: the host resolves each
   * against the workspace folder and reads none that is outside it.
   */
  readonly uses: readonly string[];
}

/** Reads a `go.work`: its `use` folders and what it replaces; everything else is read past. */
export function parseGoWork(text: string): GoWork {
  if (text.length > MAX_GO_MOD_CHARACTERS) {
    throw new GoReadError(`it is longer than ${String(MAX_GO_MOD_CHARACTERS)} characters`);
  }

  const uses: string[] = [];
  const replaces: GoReplacement[] = [];
  const unknown = new Set<string>();
  let goVersion: string | undefined;
  let toolchain: string | undefined;

  for (const entry of readStatements(text)) {
    switch (entry.verb) {
      case 'go':
        if (goVersion !== undefined) {
          throw once(entry, 'go');
        }

        goVersion = oneWord(entry, GO_VERSION, 'a Go version');
        break;
      case 'toolchain':
        if (toolchain !== undefined) {
          throw once(entry, 'toolchain');
        }

        toolchain = oneWord(entry, TOOLCHAIN, 'a toolchain');
        break;
      case 'use': {
        const [folder] = entry.args;

        if (entry.args.length !== 1 || folder === undefined || folder.length > MAX_USE_PATH) {
          throw new GoReadError(`line ${String(entry.line)}: usage: use ./path/to/module`);
        }

        push(uses, folder, MAX_USES, 'use directives');
        break;
      }
      case 'replace':
        push(replaces, readReplacement(entry), MAX_REPLACEMENTS, 'replacements');
        break;
      case 'godebug':
        break;
      default:
        if (unknown.size < MAX_UNKNOWN && isNameable(entry.verb)) {
          unknown.add(entry.verb);
        }
    }
  }

  return {
    replaces,
    unknownDirectives: [...unknown].sort(),
    uses,
    ...(goVersion === undefined ? {} : { goVersion }),
    ...(toolchain === undefined ? {} : { toolchain }),
  };
}
