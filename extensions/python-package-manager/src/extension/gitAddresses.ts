import { isTable, own, type TomlTable } from './toml';

/** More than any real project or lock names; a file chooses how many it holds. */
const MAX_ADDRESSES = 200;
const MAX_VALUES = 200_000;

/** `name @ git+https://…` in a PEP 508 requirement: the address after `git+`. */
const REQUIREMENT_GIT = /@\s*git\+(https?:\/\/[^\s;]+)/iu;
const HTTP = /^https?:\/\//iu;

/**
 * Every `http` or `https` address of a git repository a `pyproject.toml` or `poetry.lock` names,
 * wherever it stands: `name @ git+https://…` in a requirement, `git = "https://…"` in a table of
 * Poetry's or uv's, and a lock's `[package.source]` with `type = "git"`. The whole file is walked,
 * not only the tables this view reads as dependencies, so a place it does not read is not missed.
 *
 * Each is kept as its scheme, host and path only. Poetry looks a credential up for such an address
 * by its path alone, so these stay in the extension host: they decide how Poetry is run, and are
 * never shown or sent.
 */
export function httpGitAddresses(root: TomlTable): string[] {
  return withoutUserInfo(walk(root));
}

/**
 * Only the scheme, host and path: a user name or password written into an address is never kept. One
 * that cannot be parsed is kept as `UNREADABLE`, which matches no repository but still counts.
 */
function withoutUserInfo(addresses: readonly string[]): string[] {
  return [
    ...new Set(
      addresses.map((address) => {
        const url = parsed(address);

        return url ? `${url.protocol}//${url.host}${url.pathname}` : UNREADABLE;
      }),
    ),
  ];
}

const UNREADABLE = 'an address this view could not read';

function walk(root: TomlTable): string[] {
  const found = new Set<string>();
  const pending: unknown[] = [root];
  let seen = 0;

  while (pending.length > 0 && found.size < MAX_ADDRESSES && seen < MAX_VALUES) {
    const value = pending.pop();

    seen += 1;

    if (typeof value === 'string') {
      const address = REQUIREMENT_GIT.exec(value)?.[1];

      if (address !== undefined) {
        found.add(withoutRevision(address));
      }
    } else if (Array.isArray(value)) {
      pending.push(...(value as unknown[]));
    } else if (isTable(value)) {
      const git = own(value, 'git');
      const url = own(value, 'url');

      if (typeof git === 'string' && HTTP.test(git)) {
        found.add(git);
      }

      if (own(value, 'type') === 'git' && typeof url === 'string' && HTTP.test(url)) {
        found.add(url);
      }

      pending.push(...Object.keys(value).map((key) => value[key]));
    }
  }

  return [...found];
}

/** A repository the user's or the project's Poetry configuration names, by its name and address. */
export interface NamedRepository {
  readonly address: string;
  readonly name: string;
}

/**
 * The repositories whose credential Poetry would send to a git address on another host: Poetry
 * takes, for a git address, the first repository whose address has exactly the same path, whatever
 * its host (seen with Poetry 2.4.3, `Authenticator._get_repository_config_for_url` with
 * `exact_match`), and sends that repository's password from its keyring, its `auth.toml` or the
 * environment. A repository on the git address's own host is not counted: that is where its
 * credential goes anyway.
 */
export function repositoriesMatchedByPath(
  gitAddresses: readonly string[],
  repositories: readonly NamedRepository[],
): string[] {
  const names = new Set<string>();

  for (const address of gitAddresses) {
    const git = parsed(address);

    if (!git) {
      continue;
    }

    for (const repository of repositories) {
      const candidate = parsed(repository.address);

      if (candidate && candidate.pathname === git.pathname && candidate.host !== git.host) {
        names.add(repository.name);
      }
    }
  }

  return [...names].sort();
}

/** `git+https://host/repo.git@v1`: the revision after the path's last `@` is not the repository's. */
function withoutRevision(address: string): string {
  const url = parsed(address);

  if (!url) {
    return address;
  }

  url.pathname = url.pathname.replace(/@[^/]*$/u, '');
  return url.href;
}

function parsed(address: string): URL | undefined {
  try {
    return new URL(address);
  } catch {
    return undefined;
  }
}
