import { MAX_SCOPED_PROJECTS } from '../../../../src/family/projectScope';
import type { PackageDetails, PackageManagerState, SearchResultItem } from './model';
import { isValidPackageName, isValidVersion } from './names';

/**
 * The section a package no project declares yet is added to, when it is not the usual one. Absent
 * means `dependencies`; a project that declares the package keeps its section.
 */
export type InstallSection = 'development' | 'optional';

export const INSTALL_SECTIONS: readonly InstallSection[] = ['development', 'optional'];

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
  | { readonly type: 'addSource' }
  | { readonly key: string; readonly type: 'removeSource' }
  | { readonly type: 'openSettings' }
  | { readonly type: 'openFile'; readonly uri: string }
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
      readonly kind?: InstallSection;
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
      /** The projects the view was showing: the change touches no other project. */
      readonly projectUris: readonly string[];
      readonly type: 'updatePackages';
    }
  | {
      readonly ids: readonly string[];
      /** The projects the view was showing: the change touches no other project. */
      readonly projectUris: readonly string[];
      readonly type: 'consolidatePackages';
    };

const MAX_QUERY = 256;
const MAX_URI = 4096;
const MAX_LIST = 1000;
const MAX_SKIP = 10_000;

type Validator = (value: Record<string, unknown>) => boolean;

const REGISTRY_KEY = /^(?:registry|@[a-z0-9~][a-z0-9._~-]*:registry)$/u;

const VALIDATORS: Readonly<Record<WebviewToExtensionMessage['type'], Validator>> = {
  addSource: () => true,
  consolidatePackages: (value) =>
    isList(value.ids, isPackageName) && isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
  installPackage: (value) =>
    isPackageName(value.id) &&
    isVersion(value.version) &&
    (value.kind === undefined || isInstallSection(value.kind)) &&
    isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
  loadPackageDetails: (value) =>
    isRequestId(value.requestId) &&
    isPackageName(value.id) &&
    (value.version === undefined || isVersion(value.version)),
  openFile: (value) => isUri(value.uri),
  openSettings: () => true,
  filtersState: (value) => typeof value.available === 'boolean' && typeof value.shown === 'boolean',
  ready: () => true,
  removeSource: (value) => typeof value.key === 'string' && REGISTRY_KEY.test(value.key),
  search: (value) =>
    isRequestId(value.requestId) &&
    typeof value.query === 'string' &&
    value.query.length <= MAX_QUERY &&
    Number.isInteger(value.skip) &&
    (value.skip as number) >= 0 &&
    (value.skip as number) <= MAX_SKIP,
  setIncludePrerelease: (value) => typeof value.includePrerelease === 'boolean',
  uninstallPackage: (value) =>
    isPackageName(value.id) && isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
  setHold: (value) =>
    hasOnly(value, ['held', 'id', 'projectUris', 'type']) &&
    typeof value.held === 'boolean' &&
    isPackageName(value.id) &&
    isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
  updatePackages: (value) =>
    isList(value.ids, isPackageName) && isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
};

/**
 * Validates a message received from the webview. The webview is treated as untrusted input, so
 * every field is checked for type and size before the extension host acts on it. Package names and
 * versions in particular end up in command arguments, so only registry-legal text passes.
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

export function isInstallSection(value: unknown): value is InstallSection {
  return INSTALL_SECTIONS.some((section) => section === value);
}

function isUri(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_URI;
}

function isPackageName(value: unknown): value is string {
  return typeof value === 'string' && isValidPackageName(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && isValidVersion(value);
}

function isRequestId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function isList(value: unknown, isItem: (item: unknown) => boolean, max = MAX_LIST): boolean {
  return Array.isArray(value) && value.length > 0 && value.length <= max && value.every(isItem);
}

/** Whether the message carries no field but these, so nothing unchecked reaches the host. */
function hasOnly(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return Object.keys(value).every((key) => keys.includes(key));
}
