import type { DependencyKind } from '../shared/model';
import { parseRepositories } from './repositories';
import type { RepositoryDirective } from './repositories';

export interface ManifestDependency {
  readonly constraint: string;
  readonly kind: DependencyKind;
  readonly name: string;
}

export interface ComposerManifest {
  /** Direct dependencies: `require` and `require-dev`, without platform requirements. */
  readonly dependencies: readonly ManifestDependency[];
  /** True when wikimedia/composer-merge-plugin pulls in requirements this manager does not read. */
  readonly mergePlugin: boolean;
  readonly name?: string;
  /** The `url` of every `path` repository, as written. */
  readonly pathRepositories: readonly string[];
  /** `php`, `ext-*` and the like: they decide which versions resolve but are not packages. */
  readonly platform: readonly { readonly constraint: string; readonly name: string }[];
  /**
   * What `repositories` declares, addresses included. Those can hold credentials, so this stays in
   * the host: nothing the webview, a log or a message gets is built from it but the id and the type.
   */
  readonly repositories: readonly RepositoryDirective[];
  /** Relative to the manifest's folder; `vendor` unless `config.vendor-dir` names a simple path. */
  readonly vendorDir: string;
}

/**
 * The parser's message for text it cannot read can quote part of the text, and a manifest can hold
 * an address with a credential in it, so the quoted part is dropped.
 */
function parseJsonText(text: string): unknown {
  try {
    return JSON.parse(stripByteOrderMark(text)) as unknown;
  } catch (error) {
    // No cause is attached: it would carry the very text quoted above.
    // eslint-disable-next-line preserve-caught-error
    throw new SyntaxError(
      (error instanceof Error ? error.message : String(error)).replace(
        /,\s*(?:\.\.\.)?".*"(?:\.\.\.)?\s+is not valid JSON/su,
        ' is not valid JSON',
      ),
    );
  }
}

export function stripByteOrderMark(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

export const DEFAULT_VENDOR_DIR = 'vendor';

const PLATFORM =
  /^(?:php(?:-64bit|-ipv6|-zts|-debug)?|hhvm|(?:ext|lib)-[a-z0-9](?:[_.-]?[a-z0-9]+)*|composer(?:-(?:plugin|runtime)-api)?)$/u;

export function isPlatformRequirement(name: string): boolean {
  return PLATFORM.test(name.toLowerCase());
}

/** Throws a readable error when the text is not a JSON object, so discovery can warn about it. */
export function parseManifest(text: string): ComposerManifest {
  const root = parseJsonText(text);

  if (!isRecord(root)) {
    throw new Error('the top level is not an object.');
  }

  const dependencies: ManifestDependency[] = [];
  const platform: { constraint: string; name: string }[] = [];

  for (const [field, kind] of [
    ['require', 'runtime'],
    ['require-dev', 'development'],
  ] as const) {
    for (const [name, constraint] of Object.entries(asRecord(root[field]))) {
      if (typeof constraint !== 'string') {
        continue;
      }

      if (isPlatformRequirement(name)) {
        platform.push({ constraint, name: name.toLowerCase() });
      } else {
        dependencies.push({ constraint, kind, name: name.toLowerCase() });
      }
    }
  }

  const merge = asRecord(asRecord(root.extra)['merge-plugin']);
  const repositories = parseRepositories(root.repositories);

  return {
    dependencies,
    mergePlugin: Object.keys(merge).length > 0,
    pathRepositories: repositories.flatMap((directive) =>
      directive.kind === 'add' &&
      directive.repository.type === 'path' &&
      directive.repository.url !== undefined
        ? [directive.repository.url]
        : [],
    ),
    platform,
    repositories,
    vendorDir: vendorDirOf(asRecord(root.config)['vendor-dir']),
    ...(typeof root.name === 'string' && root.name ? { name: root.name } : {}),
  };
}

/** A custom vendor directory is honoured only as a plain relative path inside the project. */
function vendorDirOf(value: unknown): string {
  if (typeof value !== 'string') {
    return DEFAULT_VENDOR_DIR;
  }

  const segments = value
    .replaceAll('\\', '/')
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.');

  return segments.length === 0 ||
    value.startsWith('/') ||
    /^[a-z]:/iu.test(value) ||
    value.includes('{$') ||
    segments.includes('..')
    ? DEFAULT_VENDOR_DIR
    : segments.join('/');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}
