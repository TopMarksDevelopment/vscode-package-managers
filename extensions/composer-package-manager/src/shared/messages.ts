import type { PackageDetails, PackageManagerState, SearchResultItem } from './model';
import type { RepositoryType } from './names';
import { isRepositoryType, isValidPackageName, isValidRepositoryId, isValidVersion } from './names';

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
      /** What the title bar's filter button should offer: whether it applies, and whether filters show. */
      readonly available: boolean;
      readonly shown: boolean;
      readonly type: 'filtersState';
    }
  | { readonly type: 'openFile'; readonly uri: string }
  | { readonly file: 'auth' | 'config'; readonly type: 'openUserFile' }
  | { readonly type: 'choosePackagist' }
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
    }
  | {
      readonly id: string;
      /** Only for a project that does not declare the package yet; absent means the usual section. */
      readonly kind?: 'development';
      readonly projectUris: readonly string[];
      readonly type: 'installPackage';
      readonly version: string;
    }
  | {
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'uninstallPackage';
    }
  | {
      /** Holds or releases a package in the projects shown; never changes a project file. */
      readonly held: boolean;
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'setHold';
    }
  | {
      readonly ids: readonly string[];
      /** Update all: only what a lock change can do. A single row may change its constraint. */
      readonly lockOnly: boolean;
      readonly projectUris: readonly string[];
      readonly type: 'updatePackages';
    }
  | {
      readonly ids: readonly string[];
      readonly projectUris: readonly string[];
      readonly type: 'consolidatePackages';
    }
  | {
      /** Typed into the form, so it may hold a credential: the host refuses it and never repeats it. */
      readonly address: string;
      readonly id: string;
      readonly projectUri: string;
      /** Absent means `composer`. */
      readonly repositoryType?: RepositoryType;
      readonly type: 'addSource';
    }
  | { readonly id: string; readonly projectUri: string; readonly type: 'removeSource' };

const MAX_QUERY = 256;
const MAX_URI = 4096;
const MAX_SKIP = 10_000;
const MAX_LIST = 1000;

type Validator = (value: Record<string, unknown>) => boolean;

const VALIDATORS: Readonly<Record<WebviewToExtensionMessage['type'], Validator>> = {
  addSource: (value) =>
    hasOnly(value, ['address', 'id', 'projectUri', 'repositoryType', 'type']) &&
    (value.repositoryType === undefined || isRepositoryType(value.repositoryType)) &&
    // Only text of a plausible size: judging an address is the host's, and says why to the user.
    typeof value.address === 'string' &&
    value.address.length <= MAX_URI &&
    isRepositoryId(value.id) &&
    isUri(value.projectUri),
  consolidatePackages: (value) =>
    hasOnly(value, ['ids', 'projectUris', 'type']) &&
    isList(value.ids, isPackageName) &&
    isList(value.projectUris, isUri),
  installPackage: (value) =>
    isPackageName(value.id) &&
    isVersion(value.version) &&
    (value.kind === undefined || value.kind === 'development') &&
    isList(value.projectUris, isUri),
  loadPackageDetails: (value) =>
    isRequestId(value.requestId) &&
    isPackageName(value.id) &&
    (value.version === undefined || isVersion(value.version)),
  choosePackagist: (value) => hasOnly(value, ['type']),
  openFile: (value) => isUri(value.uri),
  openUserFile: (value) =>
    hasOnly(value, ['file', 'type']) && (value.file === 'auth' || value.file === 'config'),
  filtersState: (value) => typeof value.available === 'boolean' && typeof value.shown === 'boolean',
  ready: () => true,
  removeSource: (value) =>
    hasOnly(value, ['id', 'projectUri', 'type']) &&
    isRepositoryId(value.id) &&
    isUri(value.projectUri),
  search: (value) =>
    isRequestId(value.requestId) &&
    typeof value.query === 'string' &&
    value.query.length <= MAX_QUERY &&
    Number.isInteger(value.skip) &&
    (value.skip as number) >= 0 &&
    (value.skip as number) <= MAX_SKIP,
  setIncludePrerelease: (value) => typeof value.includePrerelease === 'boolean',
  uninstallPackage: (value) => isPackageName(value.id) && isList(value.projectUris, isUri),
  setHold: (value) =>
    hasOnly(value, ['held', 'id', 'projectUris', 'type']) &&
    typeof value.held === 'boolean' &&
    isPackageName(value.id) &&
    isList(value.projectUris, isUri),
  updatePackages: (value) =>
    isList(value.ids, isPackageName) &&
    isList(value.projectUris, isUri) &&
    typeof value.lockOnly === 'boolean',
};

/**
 * Validates a message received from the webview. The webview is treated as untrusted input, so
 * every field is checked for type and size before the extension host acts on it. Names, versions
 * and repository ids end up in URLs and in command arguments, so only Composer-legal text passes;
 * the host checks them again where it builds each command.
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

/** A message that must not carry anything else, such as a constraint that would reach a command. */
function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}

function isUri(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_URI;
}

function isPackageName(value: unknown): value is string {
  return typeof value === 'string' && isValidPackageName(value);
}

function isRepositoryId(value: unknown): value is string {
  return typeof value === 'string' && isValidRepositoryId(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && isValidVersion(value);
}

function isRequestId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** A change names what it applies to, so an empty list is refused rather than read as "all". */
function isList(value: unknown, isItem: (item: unknown) => boolean): boolean {
  return (
    Array.isArray(value) && value.length > 0 && value.length <= MAX_LIST && value.every(isItem)
  );
}
