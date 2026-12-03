import { hostOfAddress } from '../../../../src/family/extension/sourcePlace';
import type { Tool } from '../shared/model';
import type { DeclaredKey, IndexBook, WorkspaceOrigin } from './indexes';
import { encodeRoute, PYPI_KEY } from './indexes';
import type { LockedSource } from './locks';

/** PyPI's Simple API. Written here and nowhere else; no setting or file can change it. */
export const PYPI_SIMPLE = 'https://pypi.org/simple/';

/**
 * Where a dependency is looked up: on PyPI, on the indexes its project's tool would ask (as keys of
 * the index book, in stages), or nowhere, with the reason. A dependency that cannot be asked of the
 * indexes it would come from is never asked of PyPI in their place, since a name kept on a private
 * index is exactly the name that must not be sent there.
 */
export type Route =
  | { readonly kind: 'indexes'; readonly route: string }
  | { readonly kind: 'pypi' }
  | { readonly kind: 'skipped'; readonly reason: string };

/** An index a file of the project names, as the book answered for it. */
export interface ProjectIndex {
  readonly declared: DeclaredKey;
  /** It stands in for PyPI (uv's `default = true`, pip's `--index-url`). */
  readonly default: boolean;
  /** Asked only for a dependency pinned to it. */
  readonly explicit: boolean;
  /** The name a dependency pins it by, as the view shows it. */
  readonly name?: string;
  /** Poetry: asked only when no primary source has the package. */
  readonly supplemental: boolean;
}

export interface RouteContext {
  readonly book: IndexBook;
  /** The indexes the project's own files name, in their order. */
  readonly indexes: readonly ProjectIndex[];
  /** The lock, for an address it names. */
  readonly lock?: WorkspaceOrigin;
  /** pip's `--no-index` in the requirements file, or `no-index` in a uv project's `[tool.uv]`. */
  readonly noIndex?: boolean;
  /** The tool whose configuration decides; a project with none is installed with pip. */
  readonly tool: Tool | 'pip';
  readonly trusted: boolean;
  /** A `uv.toml` beside the project or its workspace root, which replaces `[tool.uv]`. */
  readonly uvToml: boolean;
  /**
   * uv may read a file for the project that discovery did not count (one above the opened folder,
   * in a skipped folder, or unread), which could name an index of its own.
   */
  readonly uvConfigUncounted?: boolean;
}

/** Whether an address is PyPI's own Simple API, as a lock writes it. */
export function isPyPi(address: string): boolean {
  let url: URL;

  try {
    url = new URL(address);
  } catch {
    return false;
  }

  return (
    url.protocol === 'https:' &&
    url.hostname === 'pypi.org' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.search === '' &&
    url.hash === '' &&
    (url.pathname === '/simple' || url.pathname === '/simple/')
  );
}

const UNTRUSTED =
  'This project names indexes of its own, which are not read until the workspace is trusted, so nothing in it is asked of PyPI.';
const UV_CONFIG_UNCOUNTED =
  'uv may read a file for this project that this view did not count (a uv.toml, or a pyproject.toml with [tool.uv], above the opened folder, or one it could not read), and it could name an index of its own, so the package is not looked up.';
const UV_TOML =
  'uv reads a uv.toml for this project (beside it, at its workspace root or in a folder above), and this view does not read a workspace’s uv.toml, so the package is not looked up.';

export function routeOf(
  dependency: { readonly index?: string },
  locked: LockedSource | undefined,
  context: RouteContext,
): Route {
  const { book } = context;

  if (context.noIndex || (context.tool === 'pip' && book.pipNoIndex)) {
    return skipped(
      !context.noIndex
        ? 'Your own pip configuration says no-index: pip asks no index, so neither does this view.'
        : context.tool === 'uv'
          ? 'Its project’s [tool.uv] says no-index: uv asks no index for it, so neither does this view.'
          : 'Its file says --no-index: pip asks no index for it, so neither does this view.',
    );
  }

  const ownIndexes = context.indexes.length > 0 || context.uvToml;

  if (dependency.index !== undefined) {
    const name = dependency.index;

    if (!context.trusted) {
      return skipped(
        `It is pinned to the index ${name.slice(0, 64)}, which is not read until the workspace is trusted.`,
      );
    }

    const pinned =
      context.indexes.find((index) => index.name === name)?.declared ??
      (context.tool === 'uv' ? book.userNamed(name) : undefined);

    return pinned
      ? staged([[pinned]])
      : skipped(
          `It is pinned to the index ${name.slice(0, 64)}, which nothing this view reads declares.`,
        );
  }

  // A lock that says where the locked version came from is believed before any configuration.
  if (locked?.kind === 'registry') {
    if (isPyPi(locked.address)) {
      return { kind: 'pypi' };
    }

    if (!context.trusted || !context.lock) {
      return skipped(
        `Its lock says it came from ${hostOfAddress(locked.address) ?? 'another index'}, and a lock is a workspace file, which is not followed until the workspace is trusted.`,
      );
    }

    return staged([
      [
        book.declare(
          { address: locked.address, kind: 'Named by a lock', tool: context.tool },
          context.lock,
        ),
      ],
    ]);
  }

  // Before the indexes are judged: what the uncounted file says is not known, trusted or not.
  if (context.uvConfigUncounted === true) {
    return skipped(UV_CONFIG_UNCOUNTED);
  }

  if (ownIndexes && !context.trusted) {
    // A `poetry.lock` entry with no source is a package from PyPI, whatever else the project names.
    return locked?.kind === 'none' ? { kind: 'pypi' } : skipped(UNTRUSTED);
  }

  if (context.uvToml) {
    return skipped(UV_TOML);
  }

  if (locked?.kind === 'none' && context.tool === 'poetry') {
    return { kind: 'pypi' };
  }

  return staged(stagesOf(context));
}

/** The indexes a tool asks for a dependency that names none, in the tool's own order. */
function stagesOf(context: RouteContext): DeclaredKey[][] {
  const user = context.book.user(context.tool);
  const pypi: DeclaredKey = { key: PYPI_KEY, label: 'PyPI' };
  const asked = context.indexes.filter((index) => !index.explicit);

  switch (context.tool) {
    case 'uv': {
      // Seen and read: uv asks its indexes in order and stops at the first that has the package,
      // the project's before the user's, with the default index last.
      const last = asked.find((index) => index.default)?.declared ?? user.default ?? pypi;

      return [
        ...asked.filter((index) => !index.default).map((index) => [index.declared]),
        ...user.others.map((index) => [index]),
        [last],
      ];
    }
    case 'poetry': {
      // Read: the primary sources together (PyPI when the project names none), and a supplemental
      // one only for a package no primary source has.
      const primary = asked.filter((index) => !index.supplemental).map((index) => index.declared);
      const supplemental = asked
        .filter((index) => index.supplemental)
        .map((index) => index.declared);

      return [
        primary.length > 0 ? primary : [pypi],
        ...(supplemental.length > 0 ? [supplemental] : []),
      ];
    }
    default:
      // Seen: pip asks the index and every extra index and takes the best version of them all.
      return [
        [
          asked.find((index) => index.default)?.declared ?? user.default ?? pypi,
          ...asked.filter((index) => !index.default).map((index) => index.declared),
          ...user.others,
        ],
      ];
  }
}

/** The route of some stages, or why it cannot be asked: one index that is not is enough. */
function staged(stages: readonly (readonly DeclaredKey[])[]): Route {
  const keys: string[][] = [];
  const seen = new Set<string>();

  for (const stage of stages) {
    const inStage: string[] = [];

    for (const index of stage) {
      if ('reason' in index) {
        return skipped(`It would be asked of ${index.label}, which is not asked. ${index.reason}`);
      }

      if (!seen.has(index.key)) {
        seen.add(index.key);
        inStage.push(index.key);
      }
    }

    if (inStage.length > 0) {
      keys.push(inStage);
    }
  }

  return keys.length === 1 && keys[0]?.length === 1 && keys[0][0] === PYPI_KEY
    ? { kind: 'pypi' }
    : { kind: 'indexes', route: encodeRoute(keys) };
}

function skipped(reason: string): Route {
  return { kind: 'skipped', reason };
}
