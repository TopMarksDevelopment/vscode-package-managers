export interface Extension {
  id: string;
  name: string;
  version: string;
  dependencies: readonly string[];
}

export interface MarketplaceVersion {
  version: string;
  preRelease: boolean;
}

export interface Entry {
  id: string;
  name: string;
  version: string;
  preRelease: boolean;
  file: string;
}

export const REGISTRIES: { readonly marketplace: 'the Marketplace'; readonly openVsx: 'Open VSX' };

export type Registry = keyof typeof REGISTRIES;

export function isPreRelease(name: string, version: string): boolean;

export function vsixName(name: string, version: string): string;

export function marketplaceQuery(ids: readonly string[]): {
  filters: {
    criteria: { filterType: number; value: string }[];
    pageNumber: number;
    pageSize: number;
  }[];
  assetTypes: string[];
  flags: number;
};

export function readMarketplace(
  ids: readonly string[],
  answer: unknown,
): Map<string, MarketplaceVersion[]>;

export function openVsxQuery(id: string, offset: number): string;

export function readOpenVsx(
  id: string,
  answer: unknown,
): { versions: MarketplaceVersion[]; received: number; total: number };

export function checkOpenVsxNamespace(publisher: string, status: number, answer: unknown): void;

export function releasePlan(input: {
  extensions: readonly Extension[];
  published: Record<Registry, ReadonlyMap<string, readonly MarketplaceVersion[]>>;
  releasePrerelease: boolean | undefined;
  publishing: boolean;
}): Record<Registry, { publish: Entry[]; unchanged: Entry[] }> & { publish: Entry[] };

export function formatPlan(publish: readonly Entry[]): string;

export function parseReleaseFlag(value: string | undefined): boolean | undefined;

export function parsePublishFlag(value: string | undefined): boolean;

export function readManifests(): {
  publisher: string;
  name: string;
  version: string;
  dependencies: string[];
}[];

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export function askMarketplace(
  ids: readonly string[],
  fetchImpl: Fetch,
): Promise<Map<string, MarketplaceVersion[]>>;

export function askOpenVsx(
  ids: readonly string[],
  fetchImpl: Fetch,
): Promise<Map<string, MarketplaceVersion[]>>;

export function main(options?: {
  env?: Record<string, string | undefined>;
  fetch?: Fetch;
  manifests?: ReturnType<typeof readManifests>;
  log?: (line: string) => void;
}): Promise<void>;
