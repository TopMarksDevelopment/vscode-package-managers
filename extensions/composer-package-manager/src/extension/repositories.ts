import { isSecureOrLocal } from '../../../../src/family/extension/localHosts';
/**
 * The repositories a project uses and which of them a package is looked up in, as Composer decides
 * them: declared order, with the user's global `config.json` after the project's and Packagist
 * last. Everything here is host-side. A declared address can hold a credential, so it lives in these
 * types and nowhere the webview, a log or a message can reach; what is shown is the id or the type.
 */

import { globMatches } from '../../../../src/family/extension/glob';
import { hostOfAddress } from '../../../../src/family/extension/sourcePlace';

/** Which packages a repository may supply, which Composer applies to Packagist as to any other. */
export interface PackageFilter {
  readonly canonical: boolean;
  readonly exclude?: readonly string[];
  /** Why the entry's own options are unusable, which Composer refuses too: it is never queried. */
  readonly invalid?: string;
  readonly only?: readonly string[];
}

export interface DeclaredRepository extends PackageFilter {
  /** Why a composer repository's address is not one to ask, without repeating it. */
  readonly addressProblem?: string;
  /**
   * What `composer config repositories.<id>` names: the key of the map form, else the `name` of a
   * list entry, which is how Composer files a repository it adds.
   */
  readonly id?: string;
  /**
   * Where Composer addresses it by place: its index in a list, or a number it used as a key.
   * `composer config --unset repositories.<position>` removes it where its id does not, which is how
   * Composer 2.7 and 2.8 treat a named list entry. A map entry keyed by an id has none.
   */
  readonly position?: string;
  /**
   * Where it is, for telling repositories apart: the host of its address, or the folder of a
   * `path` or `artifact` repository. Never a user name, password, path or query.
   */
  readonly place?: string;
  readonly type: string;
  /**
   * Kept only where it is used: a composer repository's address that is usable, and a path
   * repository's folder. Any other address can hold a credential and nothing here needs it.
   */
  readonly url?: string;
}

/** One entry of a `repositories` section: a repository, or `{"name": false}` switching one off. */
export type RepositoryDirective =
  | { readonly kind: 'add'; readonly name?: string; readonly repository: DeclaredRepository }
  | { readonly kind: 'disable'; readonly name: string };

/**
 * `repositories` is a list or a map of ids to repositories, and Composer accepts both. A number as a
 * key is a place in a list to Composer, not an id: Composer 2.7 and 2.8 turn a list into a map keyed
 * by place when they add to it, each entry keeping its `name`, so such an entry is read as a list
 * entry is.
 */
export function parseRepositories(value: unknown): RepositoryDirective[] {
  const entries: [string | undefined, unknown, string | undefined][] = Array.isArray(value)
    ? value.map((entry, index): [undefined, unknown, string] => [undefined, entry, String(index)])
    : isRecord(value)
      ? Object.entries(value).map(
          ([key, entry]): [string | undefined, unknown, string | undefined] =>
            /^\d+$/u.test(key) ? [undefined, entry, key] : [key, entry, undefined],
        )
      : [];

  return entries.flatMap(([key, entry, position]): RepositoryDirective[] => {
    if (entry === false) {
      return key === undefined ? [] : [{ kind: 'disable', name: key }];
    }

    if (!isRecord(entry)) {
      return [];
    }

    const keys = Object.keys(entry);
    const [only] = keys;

    if (keys.length === 1 && only !== undefined && entry[only] === false) {
      return [{ kind: 'disable', name: only }];
    }

    return typeof entry.type === 'string'
      ? [
          {
            kind: 'add',
            repository: declared(entry, entry.type, key ?? listName(entry), position),
            ...(key === undefined ? {} : { name: key }),
          },
        ]
      : [];
  });
}

/** Composer merges list entries by position, so a name here identifies one but never replaces one. */
function listName(entry: Record<string, unknown>): string | undefined {
  return typeof entry.name === 'string' && entry.name !== '' ? entry.name : undefined;
}

function declared(
  entry: Record<string, unknown>,
  type: string,
  id: string | undefined,
  position: string | undefined,
): DeclaredRepository {
  const only = names(entry.only);
  const exclude = names(entry.exclude);
  const invalid =
    only === 'invalid' || exclude === 'invalid'
      ? 'its only or exclude is not a list of package names'
      : only && exclude
        ? 'it sets both only and exclude, which Composer refuses'
        : entry.canonical !== undefined && typeof entry.canonical !== 'boolean'
          ? 'its canonical is not true or false'
          : undefined;

  return {
    canonical: entry.canonical !== false,
    type,
    ...(id === undefined ? {} : { id }),
    ...(position === undefined ? {} : { position }),
    ...(invalid ? { invalid } : {}),
    ...(Array.isArray(only) ? { only } : {}),
    ...(Array.isArray(exclude) ? { exclude } : {}),
    ...addressOf(type, entry.url),
    ...placeOf(type, entry.url),
  };
}

const FOLDER_TYPES = new Set(['artifact', 'path']);
const MAX_FOLDER = 200;

/**
 * Where a repository is, as far as it is safe to say: the host of an address, never what follows it
 * or what precedes it, since either can hold a credential, or the folder of a local repository.
 */
export function placeOf(type: string, value: unknown): { place?: string } {
  if (typeof value !== 'string' || value.trim() === '') {
    return {};
  }

  if (FOLDER_TYPES.has(type)) {
    return value.length <= MAX_FOLDER ? { place: value.trim() } : {};
  }

  const host = hostOfAddress(value, { scp: true });

  return host ? { place: host } : {};
}

/** Keeps an address only when something asks it or resolves it, so no other is ever held. */
function addressOf(type: string, value: unknown): { addressProblem?: string; url?: string } {
  if (typeof value !== 'string') {
    return type === 'composer' ? { addressProblem: 'it has no address' } : {};
  }

  if (type === 'path') {
    return { url: value };
  }

  if (type !== 'composer') {
    return {};
  }

  const address = usableAddress(value);

  return address.ok ? { url: address.url.href } : { addressProblem: address.reason };
}

function names(value: unknown): string[] | 'invalid' | undefined {
  if (value === undefined) {
    return undefined;
  }

  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? (value as string[])
    : 'invalid';
}

/** Where one repository in the order came from. */
export type RepositoryOrigin = 'default' | 'global' | 'project';

export interface RepositorySlot {
  /** What a message calls it: its id, else its type and place in the list that declares it. */
  readonly label: string;
  /** The key Composer files it under, which a later `{"name": false}` or same-named entry uses. */
  readonly name?: string;
  readonly origin: RepositoryOrigin;
  /** Packagist itself, until a project switches it off or replaces it. */
  readonly packagist?: true;
  /** What a project's own entry for packagist.org says about which packages it supplies. */
  readonly filter?: PackageFilter;
  readonly repository?: DeclaredRepository;
}

const PACKAGIST_NAME = 'packagist.org';
const PACKAGIST_URL = /^https?:\/\/(?:[a-z0-9-.]+\.)?packagist\.org(?:\/|$)/iu;

/**
 * The order Composer searches in once each layer has been merged onto the one before it: the
 * project's repositories, then the global ones, then Packagist, minus what a layer switches off. A
 * same-named entry replaces the one it names where it stands, and a `composer` repository on
 * packagist.org replaces the default one, as Composer's own merge does.
 */
export function composeRepositories(
  layers: readonly {
    readonly directives: readonly RepositoryDirective[];
    readonly origin: Exclude<RepositoryOrigin, 'default'>;
  }[],
): RepositorySlot[] {
  let slots: RepositorySlot[] = [
    { label: 'Packagist', name: PACKAGIST_NAME, origin: 'default', packagist: true },
  ];

  for (const layer of layers) {
    // Composer merges onto the reversed list from the last entry back, so what is declared first
    // ends up first.
    const reversed = [...slots].reverse();
    const remove = (name: string): void => {
      const index = reversed.findIndex((slot) => slot.name === name);
      const target = index >= 0 || name !== 'packagist' ? index : reversed.findIndex(isPackagist);

      if (target >= 0) {
        reversed.splice(target, 1);
      }
    };

    layer.directives
      .map((directive, position) => ({ directive, position }))
      .reverse()
      .forEach(({ directive, position }) => {
        if (directive.kind === 'disable') {
          remove(directive.name);
          return;
        }

        const { repository } = directive;
        const name = directive.name === 'packagist' ? PACKAGIST_NAME : directive.name;
        // A composer repository on packagist.org replaces the default one, and is still Packagist.
        const redefinesPackagist =
          repository.type === 'composer' && PACKAGIST_URL.test(repository.url ?? '');

        if (redefinesPackagist) {
          remove(PACKAGIST_NAME);
        }

        const slot: RepositorySlot = redefinesPackagist
          ? {
              filter: filterOf(repository),
              label: 'Packagist',
              origin: layer.origin,
              packagist: true,
              ...(name === undefined ? {} : { name }),
            }
          : {
              label: repository.id ?? `${repository.type} repository ${String(position + 1)}`,
              origin: layer.origin,
              repository,
              ...(name === undefined ? {} : { name }),
            };
        const existing =
          name === undefined ? -1 : reversed.findIndex((entry) => entry.name === name);

        if (existing >= 0) {
          reversed[existing] = slot;
        } else {
          reversed.push(slot);
        }
      });

    slots = reversed.reverse();
  }

  return slots;
}

/** The options alone: Packagist is asked at its own address, whatever the entry says. */
function filterOf({ canonical, exclude, invalid, only }: PackageFilter): PackageFilter {
  return {
    canonical,
    ...(exclude ? { exclude } : {}),
    ...(invalid ? { invalid } : {}),
    ...(only ? { only } : {}),
  };
}

function isPackagist(slot: RepositorySlot): boolean {
  return slot.packagist === true;
}

const PACKAGIST_NAMES = new Set(['packagist', 'packagist.org']);

/** `{"packagist.org": false}`, which is how a project switches Packagist off. */
export function switchesOffPackagist(directive: RepositoryDirective): boolean {
  return directive.kind === 'disable' && PACKAGIST_NAMES.has(directive.name);
}

export function usesPackagist(slots: readonly RepositorySlot[]): boolean {
  return slots.some(isPackagist);
}

/**
 * An address a request may go to: HTTPS, or HTTP to this machine, as Composer's `secure-http`
 * requires, and holding no user name or password of its own. The reason never repeats the address.
 */
export function usableAddress(
  value: string | undefined,
): { readonly ok: true; readonly url: URL } | { readonly ok: false; readonly reason: string } {
  let url: URL;

  try {
    url = new URL(value ?? '');
  } catch {
    return { ok: false, reason: 'its address is not a URL' };
  }

  if (url.username || url.password) {
    return {
      ok: false,
      reason: 'its address holds a user name or password, which belong in auth.json',
    };
  }

  if (isSecureOrLocal(url)) {
    return { ok: true, url };
  }

  return { ok: false, reason: 'its address is not https, or http to this machine' };
}

/** Whether `only` and `exclude` let the package through, which they match case-insensitively. */
export function appliesTo(repository: PackageFilter, name: string): boolean {
  if (repository.only) {
    return matchesAny(repository.only, name);
  }

  return repository.exclude ? !matchesAny(repository.exclude, name) : true;
}

function matchesAny(patterns: readonly string[], name: string): boolean {
  const lowered = name.toLowerCase();

  return patterns.some((pattern) => globMatches(pattern.toLowerCase(), lowered));
}

/** One place a package may be looked up, in the order Composer would search. */
export type RouteStep =
  | {
      /** Absent unless the project redefined Packagist as not canonical. */
      readonly canonical?: false;
      readonly kind: 'packagist';
    }
  | {
      readonly canonical: boolean;
      readonly kind: 'repository';
      readonly label: string;
      readonly url: string;
    }
  | {
      /** A repository this manager cannot ask; `claims` is one whose `only` names the package. */
      readonly claims: boolean;
      readonly kind: 'unqueried';
      readonly label: string;
      readonly reason: string;
    };

export interface PackageRoute {
  /** Said when no step can be asked: why the package is skipped, with no network. */
  readonly emptyReason?: string;
  /** Repositories of the workspace that are not applied until it is trusted. */
  readonly ignored: number;
  /** What the route comes to, for telling whether a kept answer still holds. */
  readonly key: string;
  readonly steps: readonly RouteStep[];
}

/**
 * Where to look for one package given a project's repositories. A repository whose `only` or
 * `exclude` leaves the package out is not part of its route. One of a type this manager cannot ask
 * stays in the route, because the package may be there; it becomes the answer only when its `only`
 * names the package, which makes it the one Composer would take it from.
 */
export function routeFor(
  name: string,
  slots: readonly RepositorySlot[],
  ignored: number,
): PackageRoute {
  const steps: RouteStep[] = [];

  for (const slot of slots) {
    const { repository } = slot;

    if (!repository) {
      const { filter } = slot;

      if (filter?.invalid) {
        steps.push({ claims: false, kind: 'unqueried', label: slot.label, reason: filter.invalid });
      } else if (!filter || appliesTo(filter, name)) {
        steps.push(
          filter?.canonical === false
            ? { canonical: false, kind: 'packagist' }
            : { kind: 'packagist' },
        );
      }

      continue;
    }

    if (!appliesTo(repository, name) && !repository.invalid) {
      continue;
    }

    const asking = queryability(repository);

    steps.push(
      asking.ok
        ? {
            canonical: repository.canonical,
            kind: 'repository',
            label: slot.label,
            url: asking.url,
          }
        : {
            claims: repository.only !== undefined && repository.canonical && !repository.invalid,
            kind: 'unqueried',
            label: slot.label,
            reason: asking.reason,
          },
    );
  }

  const key = [
    ...steps.map((step) =>
      step.kind === 'packagist'
        ? `packagist${step.canonical === false ? ' open' : ''}`
        : step.kind === 'repository'
          ? `repository ${step.canonical ? 'canonical' : 'open'} ${step.url}`
          : `unqueried ${step.claims ? 'claims' : 'open'} ${step.label} ${step.reason}`,
    ),
    `ignored ${String(ignored)}`,
  ].join('\n');

  return {
    ignored,
    key,
    steps,
    ...(steps.length > 0
      ? {}
      : {
          emptyReason: slots.some(isPackagist)
            ? 'Every repository the project uses, Packagist included, leaves it out with only or exclude.'
            : slots.length > 0
              ? 'Every repository the project declares leaves it out, with only or exclude, and Packagist is switched off.'
              : 'Packagist is switched off in the project that declares it, and it declares no other repository.',
        }),
  };
}

/**
 * Whether lookups can ask a repository: a `composer` one at a usable address with options Composer
 * accepts. The reason, when it cannot, never repeats the address.
 */
export function queryability(
  repository: DeclaredRepository,
): { readonly ok: true; readonly url: string } | { readonly ok: false; readonly reason: string } {
  if (repository.invalid) {
    return { ok: false, reason: repository.invalid };
  }

  if (repository.type !== 'composer') {
    return {
      ok: false,
      reason: `${repository.type} repositories cannot be queried without Composer`,
    };
  }

  return repository.url === undefined
    ? { ok: false, reason: repository.addressProblem ?? 'its address is not a URL' }
    : { ok: true, url: repository.url };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
