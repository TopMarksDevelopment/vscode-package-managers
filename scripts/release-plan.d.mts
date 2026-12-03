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

export function releasePlan(input: {
  extensions: readonly Extension[];
  marketplace: ReadonlyMap<string, readonly MarketplaceVersion[]>;
  releasePrerelease: boolean | undefined;
  publishing: boolean;
}): { publish: Entry[]; unchanged: Entry[] };

export function formatPlan(publish: readonly Entry[]): string;

export function parseReleaseFlag(value: string | undefined): boolean | undefined;

export function parsePublishFlag(value: string | undefined): boolean;

export function readManifests(): {
  publisher: string;
  name: string;
  version: string;
  dependencies: string[];
}[];
