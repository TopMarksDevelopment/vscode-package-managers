import { MAX_SCOPED_PROJECTS } from '../../../../src/family/projectScope';
import type { PackageDetails, PackageManagerState, SearchResultItem } from './model';
import { isValidPackageId } from './packageId';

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
    }
  /** Icon data URIs keyed by the `iconKey` values used in other messages. */
  | { readonly icons: Readonly<Record<string, string>>; readonly type: 'icons' };

export type WebviewToExtensionMessage =
  | { readonly type: 'addSource' }
  | { readonly type: 'openSettings' }
  | { readonly type: 'ready' }
  | {
      /** What the title bar's filter button should offer: whether it applies, and whether filters show. */
      readonly available: boolean;
      readonly shown: boolean;
      readonly type: 'filtersState';
    }
  | {
      readonly enabled: boolean;
      readonly name: string;
      readonly type: 'setSourceEnabled';
      readonly workspaceFolderUri: string;
    }
  | { readonly name: string; readonly type: 'removeSource'; readonly workspaceFolderUri: string }
  | {
      readonly name: string;
      readonly type: 'openSourceConfig';
      readonly workspaceFolderUri: string;
    }
  | { readonly type: 'openFile'; readonly uri: string }
  | { readonly includePrerelease: boolean; readonly type: 'setIncludePrerelease' }
  | {
      readonly feedKey?: string;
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
      /**
       * Where the details were opened from, when that makes the install a row's update or
       * consolidation, which a hold blocks. Absent for Browse and every other explicit choice.
       */
      readonly origin?: 'consolidate' | 'updates';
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
      /** The projects the view was showing: the update touches no other project. */
      readonly projectUris: readonly string[];
      readonly type: 'updatePackages';
    };

const MAX_TEXT = 256;
const MAX_URI = 4096;
const MAX_LIST = 1000;
const MAX_SKIP = 10_000;
const VERSION_TEXT = /^[0-9A-Za-z.+-]{1,100}$/u;

type Validator = (value: Record<string, unknown>) => boolean;

const VALIDATORS: Readonly<Record<WebviewToExtensionMessage['type'], Validator>> = {
  addSource: () => true,
  installPackage: (value) =>
    (value.origin === undefined || value.origin === 'consolidate' || value.origin === 'updates') &&
    isPackageId(value.id) &&
    isVersionText(value.version) &&
    isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
  loadPackageDetails: (value) =>
    isRequestId(value.requestId) &&
    isPackageId(value.id) &&
    (value.version === undefined || isVersionText(value.version)),
  openFile: (value) => isUri(value.uri),
  openSettings: () => true,
  openSourceConfig: (value) => isText(value.name) && isUri(value.workspaceFolderUri),
  filtersState: (value) => typeof value.available === 'boolean' && typeof value.shown === 'boolean',
  ready: () => true,
  removeSource: (value) => isText(value.name) && isUri(value.workspaceFolderUri),
  search: (value) =>
    isRequestId(value.requestId) &&
    typeof value.query === 'string' &&
    value.query.length <= MAX_TEXT &&
    Number.isInteger(value.skip) &&
    (value.skip as number) >= 0 &&
    (value.skip as number) <= MAX_SKIP &&
    (value.feedKey === undefined || isUri(value.feedKey)),
  setIncludePrerelease: (value) => typeof value.includePrerelease === 'boolean',
  setSourceEnabled: (value) =>
    typeof value.enabled === 'boolean' && isText(value.name) && isUri(value.workspaceFolderUri),
  uninstallPackage: (value) =>
    isPackageId(value.id) && isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
  setHold: (value) =>
    hasOnly(value, ['held', 'id', 'projectUris', 'type']) &&
    typeof value.held === 'boolean' &&
    isPackageId(value.id) &&
    isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
  updatePackages: (value) =>
    isList(value.ids, isPackageId) && isList(value.projectUris, isUri, MAX_SCOPED_PROJECTS),
};

/**
 * Validates a message received from the webview. The webview is treated as untrusted input, so
 * every field is checked for type and size before the extension host acts on it.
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

function isText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_TEXT;
}

function isUri(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_URI;
}

function isPackageId(value: unknown): value is string {
  return typeof value === 'string' && isValidPackageId(value);
}

function isVersionText(value: unknown): value is string {
  return typeof value === 'string' && VERSION_TEXT.test(value);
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
