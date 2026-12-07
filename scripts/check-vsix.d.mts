export function parsePlan(
  plan: string,
  mayBeEmpty?: boolean,
): {
  entries: { preRelease: boolean; file: string }[];
  problems: string[];
};

export function readZipEntries(archive: Uint8Array, wanted: readonly string[]): Map<string, Buffer>;

export function readVsixManifest(text: string): {
  publisher: string;
  id: string;
  version: string;
  preRelease: boolean;
};

export function readVsix(archive: Uint8Array): {
  packageJson: { publisher: unknown; name: unknown; version: unknown };
  vsixManifest: { publisher: string; id: string; version: string; preRelease: boolean };
};

export function checkVsixFiles(input: {
  plan: string;
  registries: Readonly<Record<string, string>>;
  extensions: readonly { publisher: string; name: string; version: string }[];
  files: ReadonlyMap<string, Uint8Array>;
}): string[];
