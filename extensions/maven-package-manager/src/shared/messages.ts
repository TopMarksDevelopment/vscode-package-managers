import { isPlainId, isPlainVersion, isRange } from './coordinates';
import type { PackageDetails, PackageManagerState, SearchResultItem } from './model';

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
  | {
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'installPackage';
      /** A version Central lists, chosen in the details; the host checks it is a plain one. */
      readonly version: string;
    }
  | {
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'uninstallPackage';
    }
  | {
      /** Holds or releases an artifact in the projects shown; never changes a project file. */
      readonly held: boolean;
      readonly id: string;
      readonly projectUris: readonly string[];
      readonly type: 'setHold';
    }
  | {
      readonly ids: readonly string[];
      readonly projectUris: readonly string[];
      readonly type: 'updatePackages';
    }
  | { readonly includePrerelease: boolean; readonly type: 'setIncludePrerelease' }
  | {
      readonly id: string;
      readonly requestId: number;
      readonly type: 'loadPackageDetails';
    }
  | {
      /** `groupId:artifactId` typed in full; the host checks it is one. */
      readonly query: string;
      readonly requestId: number;
      readonly type: 'search';
    }
  | {
      /** What the title bar's filter button should offer: whether it applies, and whether filters show. */
      readonly available: boolean;
      readonly shown: boolean;
      readonly type: 'filtersState';
    }
  | {
      /** One of the user's own settings files, by name; the host knows where it is. */
      readonly file: 'global' | 'user';
      readonly type: 'openSettings';
    }
  | {
      /** A line the host itself read in that file; the host checks it is one. */
      readonly line?: number;
      readonly type: 'openFile';
      readonly uri: string;
    };

const MAX_URI = 4096;
const MAX_QUERY = 256;
const MAX_LINE = 10_000_000;
const MAX_LIST = 1000;

type Validator = (value: Record<string, unknown>) => boolean;

const VALIDATORS: Readonly<Record<WebviewToExtensionMessage['type'], Validator>> = {
  consolidatePackages: (value) =>
    hasOnly(value, ['ids', 'projectUris', 'type']) &&
    isList(value.ids, isArtifact) &&
    isList(value.projectUris, isUri),
  installPackage: (value) =>
    hasOnly(value, ['id', 'projectUris', 'type', 'version']) &&
    isArtifact(value.id) &&
    typeof value.version === 'string' &&
    isPlainVersion(value.version) &&
    !isRange(value.version) &&
    isList(value.projectUris, isUri),
  uninstallPackage: (value) =>
    hasOnly(value, ['id', 'projectUris', 'type']) &&
    isArtifact(value.id) &&
    isList(value.projectUris, isUri),
  setHold: (value) =>
    hasOnly(value, ['held', 'id', 'projectUris', 'type']) &&
    typeof value.held === 'boolean' &&
    isArtifact(value.id) &&
    isList(value.projectUris, isUri),
  updatePackages: (value) =>
    hasOnly(value, ['ids', 'projectUris', 'type']) &&
    isList(value.ids, isArtifact) &&
    isList(value.projectUris, isUri),
  loadPackageDetails: (value) =>
    hasOnly(value, ['id', 'requestId', 'type']) &&
    isRequestId(value.requestId) &&
    typeof value.id === 'string' &&
    isArtifactId(value.id),
  filtersState: (value) =>
    hasOnly(value, ['available', 'shown', 'type']) &&
    typeof value.available === 'boolean' &&
    typeof value.shown === 'boolean',
  openFile: (value) =>
    hasOnly(value, ['line', 'type', 'uri']) &&
    typeof value.uri === 'string' &&
    value.uri.length > 0 &&
    value.uri.length <= MAX_URI &&
    (value.line === undefined ||
      (Number.isSafeInteger(value.line) &&
        (value.line as number) >= 1 &&
        (value.line as number) <= MAX_LINE)),
  openSettings: (value) =>
    hasOnly(value, ['file', 'type']) && (value.file === 'user' || value.file === 'global'),
  ready: (value) => hasOnly(value, ['type']),
  search: (value) =>
    hasOnly(value, ['query', 'requestId', 'type']) &&
    isRequestId(value.requestId) &&
    typeof value.query === 'string' &&
    value.query.length <= MAX_QUERY,
  setIncludePrerelease: (value) =>
    hasOnly(value, ['includePrerelease', 'type']) && typeof value.includePrerelease === 'boolean',
};

/**
 * Validates a message received from the webview, which renders text from POMs and so is treated as
 * untrusted: every field is checked for type and size, and nothing else is accepted. The host then
 * opens only a file it read itself; it never uses a path from a message.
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

function isArtifact(value: unknown): value is string {
  return typeof value === 'string' && isArtifactId(value);
}

function isList(value: unknown, isItem: (item: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length <= MAX_LIST && value.every(isItem);
}

function isRequestId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

/** `groupId:artifactId` that could become part of a request: nothing else is accepted. */
function isArtifactId(value: string): boolean {
  const [groupId, artifactId, ...rest] = value.split(':');

  return (
    rest.length === 0 &&
    groupId !== undefined &&
    artifactId !== undefined &&
    isPlainId(groupId) &&
    isPlainId(artifactId)
  );
}
