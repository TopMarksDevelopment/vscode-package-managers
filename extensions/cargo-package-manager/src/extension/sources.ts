import type { ConfigRegistry, ConfigSource, ConfigSources, SourceKind } from './config';
import type { ProjectSummary, RegistrySource } from '../shared/model';

/** crates.io's sparse index, which is the one place this extension asks about it. */
const CRATES_IO_HOST = 'index.crates.io';

/** What a row says of a registry that is asked, by whether a token can be sent to it. */
function askedReason(entry: ConfigRegistry, tokenSet: boolean): string {
  if (!entry.user) {
    return 'Asked without a token: it is declared by the workspace, so no token is sent to it. A registry that needs one answers 401, which is shown as a failure, never as a missing crate.';
  }

  return tokenSet
    ? 'Asked with the token you set, sent only to this registry’s index files, and only if its index says it needs one. It is not followed to another address.'
    : `Asked without a token. A registry that needs one fails, saying so; set ${envNameOf(entry.name)} (or \`token\` in your own configuration) to give it one.`;
}

/** The variable Cargo reads a registry's token from. */
export function envNameOf(name: string): string {
  return `CARGO_REGISTRIES_${name.toUpperCase().replaceAll('-', '_')}_TOKEN`;
}

const SOURCE_REASONS: Partial<Record<SourceKind, string>> = {
  directory: 'Cargo reads it from a folder; this version does not look in it.',
  git: 'Cargo reads it from a Git repository; this version does not look in it.',
  'git-index': 'Its index is a Git repository, which this version does not clone.',
  'local-registry': 'Cargo reads it from a folder; this version does not look in it.',
  sparse: 'A sparse source is asked only where it replaces crates.io, and then without a token.',
};

/**
 * The rows of the Sources tab, from what the configuration files declare: crates.io first, then each
 * registry, then the other sources. Names, kinds and hosts only: the host works out where a source
 * is, and the webview is never told an address, a token or a path outside the workspace.
 */
export function buildSources(
  facts: ConfigSources,
  projects: readonly ProjectSummary[],
  toUri: (location: string) => string,
  options: { readonly environment?: NodeJS.ProcessEnv } = {},
): RegistrySource[] {
  const usedBy = (name: string): string[] => [
    ...new Set(
      projects
        .filter((project) => project.packages.some((entry) => entry.registry === name))
        .map((project) => project.name),
    ),
  ];
  const cratesIo = facts.sources.find((entry) => entry.name === 'crates-io' && entry.replaceWith);
  // A sparse index that replaces crates.io is asked in its place, like a registry with no name.
  const mirror = cratesIo?.replaceWith
    ? facts.sources.find((entry) => entry.name === cratesIo.replaceWith && entry.kind === 'sparse')
    : undefined;
  const rows: RegistrySource[] = [
    {
      key: 'crates-io',
      kind: 'crates.io',
      name: 'crates.io',
      origin: cratesIo ? cratesIo.origin : 'Built in',
      place: CRATES_IO_HOST,
      providerSet: false,
      tokenSet: false,
      queried: cratesIo === undefined || mirror !== undefined,
      role: 'default',
      usedBy: [],
      ...(cratesIo?.replaceWith
        ? {
            reason: mirror
              ? `crates.io is replaced by the sparse source \`${cratesIo.replaceWith}\`, which is asked in its place and never crates.io itself, without a token.`
              : `crates.io is replaced by the source \`${cratesIo.replaceWith}\`. This version does not ask a replacement it cannot follow to a sparse index, so crates in a project that sees this are not looked up.`,
            replacedBy: cratesIo.replaceWith,
          }
        : {}),
      ...fileOf(cratesIo, toUri),
    },
  ];
  const used = new Map<string, number>();
  const keyOf = (prefix: string, name: string, origin: string): string => {
    const base = `${prefix}:${name}:${origin}`;
    const count = used.get(base) ?? 0;

    used.set(base, count + 1);
    return count === 0 ? base : `${base}:${String(count)}`;
  };

  for (const entry of facts.registries) {
    // Only a registry of the user's own is sent a token; a name the workspace declares is not.
    const tokenSet =
      entry.user && (entry.tokenSet || Boolean(options.environment?.[envNameOf(entry.name)]));

    rows.push({
      key: keyOf('registry', entry.name, entry.origin),
      kind: entry.kind,
      name: entry.name,
      origin: entry.origin,
      providerSet: entry.providerSet,
      queried: entry.askReason === undefined,
      reason: entry.askReason ?? askedReason(entry, tokenSet),
      tokenSet,
      role: 'registry',
      usedBy: usedBy(entry.name),
      ...(entry.place === undefined ? {} : { place: entry.place }),
      ...fileOf(entry, toUri),
    });
  }

  for (const entry of facts.sources) {
    if (entry.kind === 'builtin' && entry.name === 'crates-io') {
      continue;
    }

    rows.push({
      key: keyOf('source', entry.name, entry.origin),
      kind: entry.kind,
      name: entry.name,
      origin: entry.origin,
      providerSet: false,
      queried: false,
      role: 'source',
      tokenSet: false,
      usedBy: [],
      ...(entry.place === undefined ? {} : { place: entry.place }),
      ...(SOURCE_REASONS[entry.kind] ? { reason: SOURCE_REASONS[entry.kind] } : {}),
      ...fileOf(entry, toUri),
    });
  }

  return rows;
}

/** A workspace file can be opened by the address the host listed; the user's own has a message. */
function fileOf(
  entry: ConfigRegistry | ConfigSource | undefined,
  toUri: (location: string) => string,
): { file?: { uri: string }; userFile?: true } {
  if (!entry) {
    return {};
  }

  return entry.user ? { userFile: true } : { file: { uri: toUri(entry.location) } };
}
