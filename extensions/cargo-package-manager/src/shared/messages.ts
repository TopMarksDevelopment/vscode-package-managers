import type { PackageDetails, PackageManagerState, SearchResultItem } from './model';
import { isValidCrateName, isValidRegistryName, isValidVersion } from './names';

export type PackageTab =
  'browse' | 'consolidate' | 'installed' | 'sources' | 'updates' | 'vulnerable';

export type ExtensionToWebviewMessage =
  | { readonly state: PackageManagerState; readonly type: 'state' }
  | { readonly tab: PackageTab; readonly type: 'showTab' }
  | { readonly shown: boolean; readonly type: 'setFilters' }
  | {
      readonly append: boolean;
      readonly errors: readonly string[];
      readonly hasMore: boolean;
      readonly requestId: number;
      readonly results: readonly SearchResultItem[];
      readonly type: 'searchResults';
    }
  | {
      readonly details?: PackageDetails;
      readonly error?: string;
      readonly requestId: number;
      readonly type: 'packageDetails';
    };

export type WebviewToExtensionMessage =
  | { readonly type: 'ready' }
  | {
      /** Typed into the form, so it may hold a credential: the host never repeats it or sends it back. */
      readonly index: string;
      readonly name: string;
      /** A Cargo workspace root (or lone package) the host listed, whose folder gets the registry. */
      readonly rootUri: string;
      readonly type: 'addRegistry';
    }
  | {
      /** A Sources row the host listed; the host works out the file from its own list. */
      readonly key: string;
      readonly type: 'removeRegistry';
    }
  | {
      readonly id: string;
      /** Only for a project that does not declare the crate yet; absent means `[dependencies]`. */
      readonly kind?: 'build' | 'development';
      readonly projectUris: readonly string[];
      readonly type: 'installPackage';
      readonly version: string;
    }
  | {
      readonly ids: readonly string[];
      readonly projectUris: readonly string[];
      readonly type: 'consolidatePackages';
    }
  | { readonly projectUris: readonly string[]; readonly type: 'createLockfile' }
  | { readonly type: 'openUserConfig' }
  | {
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'uninstallPackage';
    }
  | {
      /** Holds or releases a crate in the projects shown; never changes a project file. */
      readonly held: boolean;
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'setHold';
    }
  | {
      readonly ids: readonly string[];
      /** Update all: only what a lock change can do. A single row may change its requirement. */
      readonly lockOnly: boolean;
      readonly projectUris: readonly string[];
      readonly type: 'updatePackages';
    }
  | {
      /** What the title bar's filter button should offer: whether it applies, and whether filters show. */
      readonly available: boolean;
      readonly shown: boolean;
      readonly type: 'filtersState';
    }
  | {
      /** A crate whose entry in `[workspace.dependencies]` the file should open at. */
      readonly find?: string;
      readonly type: 'openFile';
      readonly uri: string;
    }
  | { readonly includePrerelease: boolean; readonly type: 'setIncludePrerelease' }
  | {
      readonly query: string;
      readonly requestId: number;
      readonly skip: number;
      readonly type: 'search';
    }
  | {
      readonly id: string;
      readonly requestId: number;
      readonly type: 'loadPackageDetails';
      readonly version?: string;
    };

const MAX_QUERY = 256;
const MAX_URI = 4096;
const MAX_LIST = 1000;
const MAX_SKIP = 10_000;
const MAX_ADDRESS = 2048;
const MAX_KEY = 512;

type Validator = (value: Record<string, unknown>) => boolean;

const VALIDATORS: Readonly<Record<WebviewToExtensionMessage['type'], Validator>> = {
  addRegistry: (value) =>
    hasOnly(value, ['index', 'name', 'rootUri', 'type']) &&
    typeof value.name === 'string' &&
    isValidRegistryName(value.name) &&
    typeof value.index === 'string' &&
    value.index.length > 0 &&
    value.index.length <= MAX_ADDRESS &&
    isUri(value.rootUri),
  removeRegistry: (value) =>
    hasOnly(value, ['key', 'type']) &&
    typeof value.key === 'string' &&
    value.key.length > 0 &&
    value.key.length <= MAX_KEY,
  filtersState: (value) =>
    hasOnly(value, ['available', 'shown', 'type']) &&
    typeof value.available === 'boolean' &&
    typeof value.shown === 'boolean',
  consolidatePackages: (value) =>
    hasOnly(value, ['ids', 'projectUris', 'type']) &&
    isList(value.ids, isPackageName) &&
    isList(value.projectUris, isUri),
  openUserConfig: (value) => hasOnly(value, ['type']),
  createLockfile: (value) =>
    hasOnly(value, ['projectUris', 'type']) && isList(value.projectUris, isUri),
  installPackage: (value) =>
    hasOnly(value, ['id', 'kind', 'projectUris', 'type', 'version']) &&
    isPackageName(value.id) &&
    isVersion(value.version) &&
    (value.kind === undefined || value.kind === 'development' || value.kind === 'build') &&
    isList(value.projectUris, isUri),
  loadPackageDetails: (value) =>
    hasOnly(value, ['id', 'requestId', 'type', 'version']) &&
    isRequestId(value.requestId) &&
    typeof value.id === 'string' &&
    isValidCrateName(value.id) &&
    (value.version === undefined ||
      (typeof value.version === 'string' && isValidVersion(value.version))),
  openFile: (value) =>
    hasOnly(value, ['find', 'type', 'uri']) &&
    isUri(value.uri) &&
    (value.find === undefined || isPackageName(value.find)),
  ready: (value) => hasOnly(value, ['type']),
  uninstallPackage: (value) =>
    hasOnly(value, ['id', 'projectUris', 'type']) &&
    isPackageName(value.id) &&
    isList(value.projectUris, isUri),
  setHold: (value) =>
    hasOnly(value, ['held', 'id', 'projectUris', 'type']) &&
    typeof value.held === 'boolean' &&
    isPackageName(value.id) &&
    isList(value.projectUris, isUri),
  updatePackages: (value) =>
    hasOnly(value, ['ids', 'lockOnly', 'projectUris', 'type']) &&
    typeof value.lockOnly === 'boolean' &&
    isList(value.ids, isPackageName) &&
    isList(value.projectUris, isUri),
  search: (value) =>
    hasOnly(value, ['query', 'requestId', 'skip', 'type']) &&
    isRequestId(value.requestId) &&
    typeof value.query === 'string' &&
    value.query.length <= MAX_QUERY &&
    Number.isInteger(value.skip) &&
    (value.skip as number) >= 0 &&
    (value.skip as number) <= MAX_SKIP,
  setIncludePrerelease: (value) =>
    hasOnly(value, ['includePrerelease', 'type']) && typeof value.includePrerelease === 'boolean',
};

/**
 * Validates a message received from the webview, which renders registry text and so is treated as
 * untrusted: every field is checked for type and size, a crate name against crates.io's rule before
 * it can reach an index path or an address, and nothing else is accepted. The host then looks up
 * what a message names (a project, a file) in what it listed; it never uses a path from one.
 */
export function isWebviewToExtensionMessage(value: unknown): value is WebviewToExtensionMessage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;
  const validator =
    typeof record.type === 'string' && Object.hasOwn(VALIDATORS, record.type)
      ? VALIDATORS[record.type as WebviewToExtensionMessage['type']]
      : undefined;

  return validator?.(record) ?? false;
}

function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isUri(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_URI;
}

function isRequestId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isPackageName(value: unknown): value is string {
  return typeof value === 'string' && isValidCrateName(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && isValidVersion(value);
}

function isList(value: unknown, isItem: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= MAX_LIST && value.every(isItem);
}
