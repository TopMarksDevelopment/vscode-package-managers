import type { IconSource } from './packageFeed';

const MAX_CACHED_ICONS = 1000;

/**
 * Resolves package icons to `data:` URIs in the extension host so the webview never contacts
 * feeds or third-party icon hosts directly. Only recognised raster formats are accepted; SVG is
 * rejected because it can carry script.
 */
export class IconService {
  private readonly cache = new Map<string, Promise<string | undefined>>();

  public resolve(source: IconSource, signal?: AbortSignal): Promise<string | undefined> {
    let icon = this.cache.get(source.key);

    if (!icon) {
      icon = source
        .load(signal)
        .then((bytes) => (bytes ? toImageDataUri(bytes) : undefined))
        .catch(() => {
          // A failed icon is dropped from the cache so a later refresh can retry it.
          this.cache.delete(source.key);
          return undefined;
        });
      this.cache.set(source.key, icon);
      this.evictOldest();
    }

    return icon;
  }

  public async resolveMany(
    sources: readonly IconSource[],
    signal?: AbortSignal,
  ): Promise<Record<string, string>> {
    const unique = [...new Map(sources.map((source) => [source.key, source])).values()];
    const resolved = await Promise.all(
      unique.map(async (source) => [source.key, await this.resolve(source, signal)] as const),
    );
    return Object.fromEntries(
      resolved.filter((entry): entry is readonly [string, string] => entry[1] !== undefined),
    );
  }

  public clear(): void {
    this.cache.clear();
  }

  private evictOldest(): void {
    while (this.cache.size > MAX_CACHED_ICONS) {
      const oldest = this.cache.keys().next().value;

      if (oldest === undefined) {
        return;
      }

      this.cache.delete(oldest);
    }
  }
}

export function toImageDataUri(bytes: Uint8Array): string | undefined {
  const type = imageType(bytes);
  return type ? `data:${type};base64,${Buffer.from(bytes).toString('base64')}` : undefined;
}

function imageType(bytes: Uint8Array): string | undefined {
  const startsWith = (...signature: number[]): boolean =>
    signature.every((byte, index) => bytes[index] === byte);
  const ascii = (start: number, end: number): string =>
    String.fromCharCode(...bytes.subarray(start, end));

  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) {
    return 'image/png';
  }

  if (startsWith(0xff, 0xd8, 0xff)) {
    return 'image/jpeg';
  }

  if (ascii(0, 6) === 'GIF87a' || ascii(0, 6) === 'GIF89a') {
    return 'image/gif';
  }

  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') {
    return 'image/webp';
  }

  if (startsWith(0x00, 0x00, 0x01, 0x00)) {
    return 'image/x-icon';
  }

  return undefined;
}
