import type { PackageDetails, PackageManagerState, SearchResultItem } from './model';
import { isValidPackageName, isValidSectionName, isValidVersion } from './names';

export type PackageTab =
  'browse' | 'consolidate' | 'installed' | 'sources' | 'updates' | 'vulnerable';

/** Where Install declares a package that a project does not declare yet: a group or an extra. */
export interface InstallSection {
  readonly kind: 'group' | 'optional';
  readonly name: string;
}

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
      readonly id: string;
      readonly projectUris: readonly string[];
      /** Only for a project that does not declare the package yet; absent means its dependencies. */
      readonly section?: InstallSection;
      readonly type: 'installPackage';
      readonly version: string;
    }
  | {
      readonly ids: readonly string[];
      readonly projectUris: readonly string[];
      readonly type: 'consolidatePackages';
    }
  | { readonly projectUris: readonly string[]; readonly type: 'createLockfile' }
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
      /** Update all: only what a lock change can do. A single row may replace a pin. */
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
      /** A package whose line a requirements file should open at; the host finds the line. */
      readonly find?: string;
      readonly type: 'openFile';
      readonly uri: string;
    }
  /** The user's own configuration file of a tool. It names no file: the host knows which it read. */
  | { readonly tool: 'pip' | 'uv'; readonly type: 'openUserConfig' }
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

type Validator = (value: Record<string, unknown>) => boolean;

const VALIDATORS: Readonly<Record<WebviewToExtensionMessage['type'], Validator>> = {
  consolidatePackages: (value) =>
    hasOnly(value, ['ids', 'projectUris', 'type']) &&
    isList(value.ids, isPackageName) &&
    isList(value.projectUris, isUri),
  createLockfile: (value) =>
    hasOnly(value, ['projectUris', 'type']) && isList(value.projectUris, isUri),
  filtersState: (value) =>
    hasOnly(value, ['available', 'shown', 'type']) &&
    typeof value.available === 'boolean' &&
    typeof value.shown === 'boolean',
  installPackage: (value) =>
    hasOnly(value, ['id', 'projectUris', 'section', 'type', 'version']) &&
    isPackageName(value.id) &&
    isVersion(value.version) &&
    (value.section === undefined || isInstallSection(value.section)) &&
    isList(value.projectUris, isUri),
  loadPackageDetails: (value) =>
    hasOnly(value, ['id', 'requestId', 'type', 'version']) &&
    isRequestId(value.requestId) &&
    isPackageName(value.id) &&
    (value.version === undefined || isVersion(value.version)),
  openFile: (value) =>
    hasOnly(value, ['find', 'type', 'uri']) &&
    isUri(value.uri) &&
    (value.find === undefined || isPackageName(value.find)),
  openUserConfig: (value) =>
    hasOnly(value, ['tool', 'type']) && (value.tool === 'pip' || value.tool === 'uv'),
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
};

/**
 * Validates a message received from the webview, which renders index text and so is treated as
 * untrusted: every field is checked for type and size, a package name against the PEP 508 rule and a
 * version against its one spelling before either can reach an address or a command, and nothing else
 * is accepted. The host then looks up what a message names (a project, a file, a section) in what
 * it listed; it never uses a path from one.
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
  return typeof value === 'string' && isValidPackageName(value);
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && isValidVersion(value);
}

function isInstallSection(value: unknown): value is InstallSection {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const record = value as Record<string, unknown>;

  return (
    hasOnly(record, ['kind', 'name']) &&
    (record.kind === 'group' || record.kind === 'optional') &&
    typeof record.name === 'string' &&
    isValidSectionName(record.name)
  );
}

function isList(value: unknown, isItem: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= MAX_LIST && value.every(isItem);
}
