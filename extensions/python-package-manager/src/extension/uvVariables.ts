/**
 * uv does the same in the requirements of a wheel, an sdist or a git repository that a requirement
 * or a `[tool.uv.sources]` entry names by address, and follows what they name, even with
 * `--no-build` (seen: a direct-URL wheel's `Requires-Dist` and a git repository's `pyproject.toml`
 * each sent the value). This view cannot read that metadata before uv does, so a uv project is not
 * run either when it, or anything it reaches, names a requirement or source by address. A
 * requirement an index answers is not one.
 *
 * uv 0.11.32 fills `${NAME}` in the address of a PEP 508 requirement from the environment, for any
 * variable, and sends the result: a project's `"alpha @ http://${SOME_TOKEN}@host/…"` sent the
 * value as Basic credentials (seen). It does so wherever it parses a requirement: the project's own
 * tables, every member of its workspace (one lock resolves them all), and the project found at each
 * local path a requirement or `[tool.uv.sources]` names, whose own requirements uv reads and
 * follows. So a uv project is not run when `${` is written in any of them, or when one of those
 * paths is not a project this view has read.
 */

/** One `pyproject.toml` project, as far as reaching a `${` from it goes. */
export interface UvReachNode {
  /** The project's own location; the key of the result. */
  readonly key: string;
  /** The project's folder, spelled as `paths` are. */
  readonly directory: string;
  /** Its uv workspace's root, by location: every member reads what any other does. */
  readonly workspace?: string;
  /** The file of its own where `${` is written (its `pyproject.toml` or a `uv.toml` uv reads). */
  readonly variableIn?: string;
  /** The file of its own that names a requirement or source by address. */
  readonly addressIn?: string;
  /** The folders its local paths name, resolved; undefined for one that could not be resolved. */
  readonly paths: readonly (string | undefined)[];
  /** It names a local path this view could not read at all. */
  readonly pathsUnread: boolean;
}

export type UvReach =
  | { readonly kind: 'variable'; readonly file: string }
  | { readonly kind: 'address'; readonly file: string }
  | { readonly kind: 'unread-path' };

/**
 * What each project reaches that uv must not be run over, by the project's key: the first file with
 * a `${` among everything uv reads for it, or else the first that names a requirement or source by
 * address, or else a local path that is not a project this view has read. A project that reaches
 * none of them has no entry.
 */
export function uvReach(nodes: readonly UvReachNode[]): Map<string, UvReach> {
  const byDirectory = new Map(nodes.map((node) => [node.directory, node]));
  const members = new Map<string, UvReachNode[]>();

  for (const node of nodes) {
    if (node.workspace !== undefined) {
      members.set(node.workspace, [...(members.get(node.workspace) ?? []), node]);
    }
  }

  const result = new Map<string, UvReach>();

  for (const start of nodes) {
    const seen = new Set<string>([start.key]);
    const pending: UvReachNode[] = [start];
    let variable: string | undefined;
    let address: string | undefined;
    let unread = false;

    while (pending.length > 0 && variable === undefined) {
      const node = pending.shift() as UvReachNode;

      variable = node.variableIn;
      address ??= node.addressIn;
      unread ||= node.pathsUnread;

      const next: UvReachNode[] = [
        ...(node.workspace === undefined ? [] : (members.get(node.workspace) ?? [])),
      ];

      for (const folder of node.paths) {
        const target = folder === undefined ? undefined : byDirectory.get(folder);

        if (target === undefined) {
          unread = true;
        } else {
          next.push(target);
        }
      }

      for (const each of next) {
        if (!seen.has(each.key)) {
          seen.add(each.key);
          pending.push(each);
        }
      }
    }

    if (variable !== undefined) {
      result.set(start.key, { file: variable, kind: 'variable' });
    } else if (address !== undefined) {
      result.set(start.key, { file: address, kind: 'address' });
    } else if (unread) {
      result.set(start.key, { kind: 'unread-path' });
    }
  }

  return result;
}

/** Why uv is not run for a project, from what it reaches. */
export function uvReachReason(reach: UvReach): string {
  if (reach.kind === 'variable') {
    return `A requirement uv reads for it is written with \${…}, in ${reach.file}. uv fills \${NAME} in a requirement’s address from your environment, a token or password of yours included, and sends the result to the host the address names, so uv is not run for it and nothing is changed here.`;
  }

  return reach.kind === 'address'
    ? `A requirement or source uv reads for it names a package by address (a URL, a git repository or a file), in ${reach.file}. uv reads that package’s own requirements, which this view cannot see first, fills \${NAME} in them from your environment, a token or password of yours included, and fetches what they name, so uv is not run for it and nothing is changed here. Lock it in a terminal if you trust every address it reaches.`
    : 'It, its uv workspace or a project it depends on by path names a local path this view does not read as a project. uv reads the requirements found there, and fills ${NAME} in them from your environment, a token or password of yours included, so uv is not run for it and nothing is changed here.';
}
