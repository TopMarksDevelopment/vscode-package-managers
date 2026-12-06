import type { PackageDetails, PackageManagerState, SearchResultItem } from './model';
import { isValidModulePath, isValidVersion } from './names';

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
      readonly ids: readonly string[];
      readonly projectUris: readonly string[];
      readonly type: 'consolidatePackages';
    }
  | { readonly projectUris: readonly string[]; readonly type: 'createLockfile' }
  | { readonly type: 'openUserConfig' }
  | {
      readonly id: string;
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
      /** Holds or releases a module in the projects shown; never changes a project file. */
      readonly held: boolean;
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'setHold';
    }
  | {
      /**
       * Update all: a requirement pinned to a commit is left for its own row's Update, since a pin is
       * chosen on purpose and a button that moves everything should not undo it.
       */
      readonly all?: boolean;
      readonly ids: readonly string[];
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
      /** A module whose `require` line the file should open at; the host finds the line. */
      readonly module?: string;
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
const MAX_SKIP = 10_000;
const MAX_LIST = 1000;

type Validator = (value: Record<string, unknown>) => boolean;

const VALIDATORS: Readonly<Record<WebviewToExtensionMessage['type'], Validator>> = {
  consolidatePackages: (value) =>
    hasOnly(value, ['ids', 'projectUris', 'type']) &&
    isList(value.ids, isModule) &&
    isList(value.projectUris, isUri),
  createLockfile: (value) =>
    hasOnly(value, ['projectUris', 'type']) && isList(value.projectUris, isUri),
  openUserConfig: (value) => hasOnly(value, ['type']),
  installPackage: (value) =>
    hasOnly(value, ['id', 'projectUris', 'type', 'version']) &&
    isModule(value.id) &&
    typeof value.version === 'string' &&
    isValidVersion(value.version) &&
    isList(value.projectUris, isUri),
  filtersState: (value) =>
    hasOnly(value, ['available', 'shown', 'type']) &&
    typeof value.available === 'boolean' &&
    typeof value.shown === 'boolean',
  loadPackageDetails: (value) =>
    hasOnly(value, ['id', 'requestId', 'type', 'version']) &&
    isRequestId(value.requestId) &&
    isModule(value.id) &&
    (value.version === undefined ||
      (typeof value.version === 'string' && isValidVersion(value.version))),
  openFile: (value) =>
    hasOnly(value, ['module', 'type', 'uri']) &&
    isUri(value.uri) &&
    (value.module === undefined || isModule(value.module)),
  ready: (value) => hasOnly(value, ['type']),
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
  uninstallPackage: (value) =>
    hasOnly(value, ['id', 'projectUris', 'type']) &&
    isModule(value.id) &&
    isList(value.projectUris, isUri),
  setHold: (value) =>
    hasOnly(value, ['held', 'id', 'projectUris', 'type']) &&
    typeof value.held === 'boolean' &&
    isModule(value.id) &&
    isList(value.projectUris, isUri),
  updatePackages: (value) =>
    hasOnly(value, ['all', 'ids', 'projectUris', 'type']) &&
    (value.all === undefined || typeof value.all === 'boolean') &&
    isList(value.ids, isModule) &&
    isList(value.projectUris, isUri),
};

/**
 * Validates a message received from the webview, which renders proxy text and so is treated as
 * untrusted: every field is checked for type and size, a module path against Go's rule before it
 * can reach a proxy address, and nothing else is accepted. The host then looks up what a message
 * names (a project, a file) in what it listed; it never uses a path from one.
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

function isModule(value: unknown): value is string {
  return typeof value === 'string' && isValidModulePath(value);
}

function isList(value: unknown, isItem: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= MAX_LIST && value.every(isItem);
}
